/** SQLite: one file, one process. */
import { DatabaseSync } from "node:sqlite";
import {
  DatabaseFailed,
  GuardFailed,
  type SqlResult,
  type Statement,
} from "@agent-access/core/effect";
import { Effect, Result } from "effect";

export function openFile(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL");
  return db;
}

const whyNot = (cause: unknown) =>
  cause instanceof Error && /CHECK constraint failed: ok = 1/.test(cause.message)
    ? new GuardFailed()
    : new DatabaseFailed({ cause });

/** Synchronous from BEGIN to COMMIT, so batches of this process cannot interleave. */
export const batch = (db: DatabaseSync, statements: Statement[]) =>
  Effect.suspend(() => {
    const done = Result.try({
      try: () => {
        db.exec("BEGIN IMMEDIATE");
        const results = statements.map((statement) => run(db, statement));
        db.exec("COMMIT");
        return results;
      },
      catch: whyNot,
    });
    // A full disk makes SQLite roll back by itself; a second ROLLBACK would hide that error.
    if (Result.isFailure(done) && db.isTransaction) db.exec("ROLLBACK");
    return Effect.fromResult(done);
  });

const totalChanges = (db: DatabaseSync) =>
  Number(db.prepare("SELECT total_changes() AS n").get()?.n ?? 0);
function run(db: DatabaseSync, { sql, params = [] }: Statement): SqlResult {
  const before = totalChanges(db);
  const rows = db.prepare(sql).all(...params) as SqlResult["rows"];
  return { rows, changes: totalChanges(db) - before };
}
