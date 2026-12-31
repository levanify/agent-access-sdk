/** For programs that are neither projects nor agents. */
import type { AccessFailure } from "@agent-access/client/effect";
import { Effect } from "effect";
import { first } from "./db/database.ts";
import { sql } from "./db/statement.ts";
import type { DatabaseFailed } from "./errors.ts";
import type { Host } from "./host.ts";
import { json } from "./http/respond.ts";
import { stripeMessage } from "./payments.ts";

type Place = (request: Request) => Effect.Effect<Response, AccessFailure | DatabaseFailed, Host>;

export const PLACES: Record<string, Place> = {
  "/healthz": () => Effect.succeed(json({ ok: true })),
  // For whatever sends people here: not while the database is away. Restarting us would not help it.
  "/readyz": () =>
    first(sql`SELECT COUNT(*) AS n FROM migrations`).pipe(
      Effect.catchTag("DatabaseFailed", () => Effect.succeed(null)),
      Effect.map((ready) => json({ ok: ready !== null }, ready ? 200 : 503)),
    ),
  "/payments/stripe": stripeMessage,
};
