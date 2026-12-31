/** Brings a database up to date. */
import { Effect } from "effect";
import { batch, first } from "./database.ts";
import { MIGRATIONS } from "./schema.ts";
import { sql } from "./statement.ts";

const applied = Effect.fnUntraced(function* () {
  return (yield* first<{ n: number }>(sql`SELECT COUNT(*) AS n FROM migrations`))?.n ?? 0;
});

/**
 * Safe to call on every start and from several servers at once: each step and its row commit together,
 * and the loser of a race sees the row and moves on.
 */
export const migrate = Effect.fn("db.migrate")(function* (migrations: string[][] = MIGRATIONS) {
  yield* batch([sql`CREATE TABLE IF NOT EXISTS migrations (step INTEGER PRIMARY KEY)`]);
  for (let step = yield* applied(); step < migrations.length; step++)
    yield* batch([
      sql`INSERT INTO migrations (step) VALUES (${step})`,
      ...(migrations[step] ?? []).map((text) => ({ sql: text })),
    ]).pipe(
      Effect.catchTag("DatabaseFailed", (failure) =>
        Effect.flatMap(applied(), (now) => (now <= step ? Effect.fail(failure) : Effect.void)),
      ),
    );
});
