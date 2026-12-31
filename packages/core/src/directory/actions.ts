/** What agents did, for the admins of the organization they worked for. */

import type { ActionRecord, Outcome, RecordedAction } from "@agent-access/client";
import { Effect } from "effect";
import { all, batch } from "../db/database.ts";
import { sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime } from "../host.ts";
import { projects } from "./projects.ts";
import type { Project } from "./types.ts";

const KEPT_DAYS = 90;
/** Stands for whatever somebody did with what is only theirs. Also in `updateProject`. */
const PRIVATE = "private";

/**
 * A product says what it did, and Kit what it asked for, also when no answer came. Both have the same
 * trace. Sending a record twice keeps the first.
 */
export const recordActions = Effect.fn("actions.recordActions")(function* (
  from: Project,
  actions: readonly ActionRecord[],
) {
  const isGateway = from.kind === "gateway";
  if (!isGateway && actions.some(({ product }) => product !== undefined))
    return yield* refused("invalid", "Only the gateway reports for other products.");
  const products = isGateway ? yield* projects() : [];
  const at = yield* currentTime;
  yield* batch([
    sql`DELETE FROM agent_actions
        WHERE recorded_at < ${new Date(at.getTime() - KEPT_DAYS * 86_400_000).toISOString()}`,
    ...actions.map((one) => {
      const about = products.find(({ handle }) => handle && handle === one.product) ?? from;
      // One that is not known any more may have been personal.
      const unknown = one.product !== undefined && about === from;
      const [action, item] = unknown ? [PRIVATE, null] : [one.action, one.item];
      // The database says what is personal, because a product can become so at this moment.
      return sql`INSERT INTO agent_actions (reported_by, id, organization_id, project_id, person_id,
                   connection_id, agent, trace, action, outcome, item, ms, at, recorded_at)
                 SELECT ${from.id}, ${one.id}, o.id, ${about.id}, ${one.person}, ${one.connection},
                   (SELECT name FROM connections WHERE id = ${one.connection}), ${one.trace},
                   CASE WHEN p.id IS NULL THEN ${action} ELSE ${PRIVATE} END, ${one.outcome},
                   CASE WHEN p.id IS NULL THEN ${item} END, ${one.ms}, ${one.at}, ${at.toISOString()}
                 FROM organizations o
                 LEFT JOIN projects p ON p.id = ${about.id} AND p.kind = 'personal'
                 WHERE o.id = ${one.organization}
                 ON CONFLICT (reported_by, id) DO NOTHING`;
    }),
  ]);
});

interface Row {
  id: string;
  at: string;
  recorded_at: string;
  person_id: string;
  person: string | null;
  connection_id: string;
  agent: string | null;
  product: string | null;
  trace: string | null;
  action: string;
  outcome: Outcome;
  item: string | null;
  ms: number | null;
  replaces: string | null;
}
const PAGE = 100;
/** Longer than it takes to store a record, or a follower would pass by one that is still on its way. */
const SETTLED_MS = 30_000;

/** One for each call: what Kit says about a product counts only until the product said how it ended. */
const EACH_ONCE = `(a.reported_by = a.project_id OR a.trace IS NULL OR NOT EXISTS (
  SELECT 1 FROM agent_actions b WHERE b.trace = a.trace AND b.project_id = a.project_id
    AND b.organization_id = a.organization_id AND b.reported_by = b.project_id))`;
const SELECT = `SELECT a.*, u.name AS person, p.name AS product,
  CASE WHEN a.reported_by = a.project_id THEN (SELECT MIN(k.id) FROM agent_actions k
    WHERE k.trace = a.trace AND k.project_id = a.project_id
      AND k.organization_id = a.organization_id AND k.reported_by <> k.project_id) END AS replaces
  FROM agent_actions a
  LEFT JOIN auth_user u ON u.id = a.person_id LEFT JOIN projects p ON p.id = a.project_id`;
const toAction = (row: Row): RecordedAction => ({
  ...{ id: row.id, at: row.at, person: row.person_id, personName: row.person },
  ...{ connection: row.connection_id, agent: row.agent ?? "Removed agent" },
  ...{ product: row.product ?? "Removed product", action: row.action, outcome: row.outcome },
  ...{ trace: row.trace, item: row.item, ms: row.ms },
  ...(row.replaces !== null && { replaces: row.replaces }),
});

/** Newest first. `trouble` leaves out what went well. */
export const latestActions = Effect.fn("actions.latestActions")(function* (
  organization: string,
  { trouble }: { trouble: boolean },
) {
  const rows = yield* all<Row>({
    sql: `${SELECT} WHERE a.organization_id = ? AND ${EACH_ONCE}
          ${trouble ? "AND a.outcome <> 'ok'" : ""}
          ORDER BY a.recorded_at DESC, a.id DESC LIMIT ${PAGE}`,
    params: [organization],
  });
  return rows.map(toAction);
});

/** Oldest first, for a program that keeps its own copy. */
export const actionsAfter = Effect.fn("actions.actionsAfter")(function* ({
  organization,
  after = "",
}: {
  organization: string;
  after?: string | undefined;
}) {
  const [recorded = "", id = ""] = after.split("|");
  const settled = new Date((yield* currentTime).getTime() - SETTLED_MS).toISOString();
  const rows = yield* all<Row>({
    sql: `${SELECT} WHERE a.organization_id = ? AND ${EACH_ONCE}
          AND (a.recorded_at > ? OR (a.recorded_at = ? AND a.id > ?)) AND a.recorded_at <= ?
          ORDER BY a.recorded_at, a.id LIMIT ${PAGE}`,
    params: [organization, recorded, recorded, id, settled],
  });
  const last = rows.at(-1);
  return {
    actions: rows.map(toAction),
    next: last ? `${last.recorded_at}|${last.id}` : after,
  };
});
