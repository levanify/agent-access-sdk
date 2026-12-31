/** The ways to ask the database. */
import type { AccessRefused } from "@agent-access/client/effect";
import { Effect } from "effect";
import { DatabaseFailed } from "../errors.ts";
import { Database } from "../host.ts";
import type { SqlResult, Statement } from "../ports.ts";

const ask = (statements: Statement[]) => Effect.flatMap(Database, ({ batch }) => batch(statements));

/** All of them or none. Without a guard: those go through `guarded`. */
export const batch = (statements: Statement[]) =>
  ask(statements).pipe(
    Effect.catchTag("GuardFailed", (guard) =>
      Effect.fail(new DatabaseFailed({ cause: guard.cause ?? guard })),
    ),
  );

export const all = <Row>(statement: Statement) =>
  // What a row has is what the statement asks for.
  Effect.map(batch([statement]), ([result]) => (result as SqlResult<Row>).rows);

export const first = <Row>(statement: Statement) =>
  Effect.map(all<Row>(statement), ([row]) => row ?? null);

/** Run a guarded batch; a failed guard becomes the refusal returned by `onFail`. */
export const guarded = <R = never>(
  statements: Statement[],
  onFail: () => AccessRefused | Effect.Effect<AccessRefused, AccessRefused | DatabaseFailed, R>,
): Effect.Effect<SqlResult[], AccessRefused | DatabaseFailed, Database | R> =>
  ask(statements).pipe(
    Effect.catchTag("GuardFailed", () => {
      const why = onFail();
      return Effect.flatMap(Effect.isEffect(why) ? why : Effect.succeed(why), (refusal) =>
        Effect.fail(refusal),
      );
    }),
  );
