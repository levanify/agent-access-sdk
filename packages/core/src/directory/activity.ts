/** What an organization's admins can look back on. Written in the same batch as what it is about. */

import { Effect } from "effect";
import { all } from "../db/database.ts";
import { sql } from "../db/statement.ts";
import { currentTime } from "../host.ts";
import { stored } from "../stored.ts";
import { newId } from "../tokens.ts";
import type { Action, ActivityDetails, ActivityEntry } from "./types.ts";

export const logged = Effect.fn("activity.logged")(function* <A extends Action>(
  organization: string,
  /** Null for the server itself. */
  person: string | null,
  action: A,
  detail: ActivityDetails[A],
) {
  return sql`INSERT INTO activity (id, organization_id, at, person_id, action, detail)
      VALUES (${yield* newId("act")}, ${organization}, ${(yield* currentTime).toISOString()}, ${person}, ${action},
              ${JSON.stringify(detail)})`;
});

export const recentActivity = Effect.fn("activity.recentActivity")(function* (
  organization: string,
) {
  const rows = yield* all<{ action: string; detail: string; at: string; by: string | null }>(
    sql`SELECT a.action, a.detail, a.at, p.name AS by FROM activity a
        LEFT JOIN auth_user p ON p.id = a.person_id
        WHERE a.organization_id = ${organization} ORDER BY a.at DESC, a.id LIMIT 100`,
  );
  return rows.map((row) => ({ ...row, detail: stored(row.detail) }) as ActivityEntry);
});
