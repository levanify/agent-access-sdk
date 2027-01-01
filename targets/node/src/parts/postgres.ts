/** Postgres: every batch is one serializable transaction, which is run again when others were faster. */
import {
  DatabaseFailed,
  GuardFailed,
  type SqlResult,
  type Statement,
} from "@agent-access/core/effect";
import { Effect, Exit, Random, Result } from "effect";
import pg from "pg";
import { type Query, toPostgres } from "./dialect.ts";

const { builtins } = pg.types;

/** Results as SQLite gives them: every number a number, booleans 0 or 1. */
const parsers: Record<number, (text: string) => number> = {
  [builtins.INT8]: Number, // COUNT(*)
  [builtins.NUMERIC]: Number, // SUM of integers
  [builtins.BOOL]: (text) => (text === "t" ? 1 : 0),
};
const types = {
  getTypeParser: (oid: number, format?: "text" | "binary") =>
    parsers[oid] ?? pg.types.getTypeParser(oid, format),
} as pg.CustomTypesConfig;

/** `report` hears of connections that were lost. */
export function openPool(connectionString: string, max: number, report: (line: string) => void) {
  const pool = new pg.Pool({
    connectionString,
    types,
    max,
    connectionTimeoutMillis: 10_000,
  });
  // A connection that drops, busy or idle, is replaced on the next query; unhandled, its error event
  // would end the process. A busy one also fails its query, which is where that is dealt with.
  pool.on("error", (error) => report(`Postgres connection lost: ${error.message}`));
  pool.on("connect", (client) => client.on("error", () => {}));
  return pool;
}

const asked = <A>(ask: () => Promise<A>) =>
  Effect.tryPromise({ try: ask, catch: (cause) => new DatabaseFailed({ cause }) });

export const batch = Effect.fn("postgres.batch")(function* (
  pool: pg.Pool,
  statements: Statement[],
) {
  const queries = statements.map(toPostgres);
  const mustWin = statements.some((statement) => statement.mustWin);
  let hasLock = true;
  let waits = 0;
  for (let attempt = 1; ; attempt++) {
    const isAlone = mustWin && attempt > PATIENCE && waits < WAITS;
    const lock = hasLock ? (isAlone ? ALONE : BESIDE_OTHERS) : "";
    const tried = yield* Effect.result(runBatch(pool, BEGIN + lock, queries));
    if (Result.isSuccess(tried)) return tried.success;
    const { failure } = tried;
    // A new database has no `guards` until its first migration is done, and a login that does not own
    // it may lack the right to lock it. Then the batch goes on as if there were no such lock.
    if (hasLock && ["42P01", "42501"].includes(codeOf(failure.cause) ?? "")) {
      if (isAlone) waits = WAITS;
      else hasLock = false;
      continue;
    }
    if (codeOf(failure.cause) === "55P03") waits++;
    if (isGuardFailure(failure.cause)) return yield* new GuardFailed();
    if (attempt >= attemptsFor(failure.cause)) return yield* failure;
    yield* Effect.sleep((yield* Random.next) * Math.min(10 * 2 ** attempt, 500));
  }
});

// Behind a pooler such as PgBouncer the next transaction may get another connection, and settings of a
// connection are refused. So nothing here outlives its transaction, and statements have no names.
const BEGIN = "BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL statement_timeout = '30s'";

/**
 * Whoever deletes what others change all the time can lose to them on every attempt, and so somebody
 * could keep a person from taking their account back. A batch that must win and lost this often runs
 * alone: it waits for those that have begun, and new ones wait for it. Only those that end access may,
 * or whoever makes many others lose would hold up everybody. Each batch takes this one lock before
 * anything else, so no two of them hold what the other needs. And it has to be LOCK: a function for
 * locks would settle what the transaction sees before it has waited.
 */
const PATIENCE = 4;
const BESIDE_OTHERS = "; LOCK TABLE guards IN ROW EXCLUSIVE MODE";
// While it waits or runs, new ones wait behind it. If one that has begun hangs, or a server of an older
// version that does not take this lock holds a row that it needs, they do so this often at most.
const WAITS = 3;
const ALONE = "; SET LOCAL lock_timeout = '2s'; LOCK TABLE guards IN EXCLUSIVE MODE";

const runBatch = (pool: pg.Pool, begin: string, queries: Query[]) =>
  Effect.acquireUseRelease(
    asked(() => pool.connect()),
    (client) =>
      Effect.gen(function* () {
        yield* asked(() => client.query(begin));
        const results: SqlResult[] = [];
        for (const query of queries) {
          const { rows, command, rowCount } = yield* asked(() => client.query(query));
          const isWrite = command === "INSERT" || command === "UPDATE" || command === "DELETE";
          results.push({ rows, changes: isWrite ? (rowCount ?? 0) : 0 });
        }
        yield* asked(() => client.query("COMMIT"));
        return results;
      }),
    (client, exit) =>
      Exit.isSuccess(exit)
        ? Effect.sync(() => client.release())
        : asked(() => client.query("ROLLBACK")).pipe(
            Effect.match({
              onSuccess: () => client.release(),
              // Nobody knows what this connection still does, so it is not used again.
              onFailure: () => client.release(true),
            }),
          ),
  );

const codeOf = (error: unknown) => (error instanceof pg.DatabaseError ? error.code : undefined);
const isGuardFailure = (error: unknown) =>
  error instanceof pg.DatabaseError && error.code === "23514" && error.table === "guards";

/** How often a batch may run when it fails like this. Each run sees what others have committed. */
function attemptsFor(error: unknown): number {
  switch (codeOf(error)) {
    case "40001": // serialization failure
    case "40P01": // deadlock
    case "55P03": // others did not let it run alone in time
      return 20;
    // Two batches passed their guards and inserted the same key, or both found no table and created
    // it. Next time the loser sees the winner's work, as if they had run in turn. A real duplicate
    // fails the same way again.
    case "23505": // unique violation
    case "42P07": // duplicate table
    case "42710": // duplicate object: the type that comes with a table
      return 3;
    default:
      return 1;
  }
}
