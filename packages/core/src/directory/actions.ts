/** What agents did, for the admins of the organization they worked for. */
import {
  AccessError,
  type ActionRecord,
  type Outcome,
  type RecordedAction,
} from "@agent-access/client";
import { all, sql } from "../db/sql.ts";
import type { Context } from "../ports.ts";
import { type Project, projects } from "./projects.ts";

const KEPT_DAYS = 90;
/** Stands for whatever somebody did with what is only theirs. */
const PRIVATE = "private";

/**
 * A product says what it did, and Kit what it asked for, also when no answer came. Both have the same
 * trace. Sending a record twice keeps the first.
 */
export async function recordActions(
  ctx: Context,
  from: Project,
  actions: readonly ActionRecord[],
): Promise<void> {
  const { db, now } = ctx.ports;
  const isGateway = from.kind === "gateway";
  if (!isGateway && actions.some(({ product }) => product !== undefined))
    throw new AccessError("invalid", "Only the gateway reports for other products.");
  const products = isGateway ? await projects(ctx) : [];
  const at = now();
  await db.batch([
    sql`DELETE FROM agent_actions
        WHERE recorded_at < ${new Date(at.getTime() - KEPT_DAYS * 86_400_000).toISOString()}`,
    ...actions.map((one) => {
      const about = products.find(({ handle }) => handle && handle === one.product) ?? from;
      // One that is not known any more may have been personal.
      const personal = about.kind === "personal" || (one.product !== undefined && about === from);
      return sql`INSERT INTO agent_actions (reported_by, id, organization_id, project_id, person_id,
                   connection_id, agent, trace, action, outcome, item, ms, at, recorded_at)
                 SELECT ${from.id}, ${one.id}, id, ${about.id}, ${one.person}, ${one.connection},
                   (SELECT name FROM connections WHERE id = ${one.connection}), ${one.trace},
                   ${personal ? PRIVATE : one.action}, ${one.outcome}, ${personal ? null : one.item},
                   ${one.ms}, ${one.at}, ${at.toISOString()}
                 FROM organizations WHERE id = ${one.organization}
                 ON CONFLICT (reported_by, id) DO NOTHING`;
    }),
  ]);
}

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
}
const PAGE = 100;

/** One for each call: what Kit says counts only until the product said how it ended. */
const EACH_ONCE = `(g.kind IS NULL OR g.kind <> 'gateway' OR a.trace IS NULL OR NOT EXISTS (
  SELECT 1 FROM agent_actions b WHERE b.trace = a.trace AND b.project_id = a.project_id
    AND b.organization_id = a.organization_id AND b.reported_by = b.project_id))`;
const SELECT = `SELECT a.*, u.name AS person, p.name AS product FROM agent_actions a
  LEFT JOIN auth_user u ON u.id = a.person_id LEFT JOIN projects p ON p.id = a.project_id
  LEFT JOIN projects g ON g.id = a.reported_by`;
const toAction = (row: Row): RecordedAction => ({
  ...{ id: row.id, at: row.at, person: row.person_id, personName: row.person },
  ...{ connection: row.connection_id, agent: row.agent ?? "Removed agent" },
  ...{ product: row.product ?? "Removed product", action: row.action, outcome: row.outcome },
  ...{ trace: row.trace, item: row.item, ms: row.ms },
});

/** Newest first. `trouble` leaves out what went well. */
export async function latestActions(
  { ports }: Context,
  organization: string,
  { trouble }: { trouble: boolean },
): Promise<RecordedAction[]> {
  const rows = await all<Row>(ports.db, {
    sql: `${SELECT} WHERE a.organization_id = ? AND ${EACH_ONCE}
          ${trouble ? "AND a.outcome <> 'ok'" : ""}
          ORDER BY a.recorded_at DESC, a.id DESC LIMIT ${PAGE}`,
    params: [organization],
  });
  return rows.map(toAction);
}

/** Oldest first, for a program that keeps its own copy. */
export async function actionsAfter(
  { ports }: Context,
  { organization, after }: { organization: string; after?: string | undefined },
): Promise<{ actions: RecordedAction[]; next: string | null }> {
  const [recorded = "", id = ""] = after?.split("|") ?? [];
  const rows = await all<Row>(ports.db, {
    sql: `${SELECT} WHERE a.organization_id = ? AND ${EACH_ONCE}
          AND (a.recorded_at > ? OR (a.recorded_at = ? AND a.id > ?))
          ORDER BY a.recorded_at, a.id LIMIT ${PAGE}`,
    params: [organization, recorded, recorded, id],
  });
  const last = rows.at(-1);
  return {
    actions: rows.map(toAction),
    next: last && rows.length === PAGE ? `${last.recorded_at}|${last.id}` : null,
  };
}
