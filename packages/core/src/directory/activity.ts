/** What an organization's admins can look back on. Written in the same batch as what it is about. */
import type { OrganizationRole, Rules, Scope } from "@agent-access/client";
import { all, sql } from "../db/sql.ts";
import { newId } from "../ids.ts";
import type { Context, Statement } from "../ports.ts";

/** Names are written down as they were, because the person or group may be gone when it is read. */
export interface ActivityDetails {
  "organization.created": Record<never, never>;
  "organization.renamed": { name: string };
  "rules.changed": Rules;
  "limit.changed": { credits: number | null };
  "member.joined": { name: string; role: OrganizationRole };
  "member.removed": { name: string };
  "member.role": { name: string; role: OrganizationRole };
  "group.created": { group: string };
  "group.removed": { group: string };
  "group.joined": { group: string; name: string };
  "group.left": { group: string; name: string };
  "invitation.created": { email: string; about: string; role: OrganizationRole | null };
  "invitation.accepted": { email: string; about: string };
  "invitation.removed": { email: string; about: string };
  "credits.added": { credits: number; note: string };
  "product.permitted": { product: string; who: string; scopes: Scope[] };
  "product.ended": { product: string; who: string };
  "agent.connected": { agent: string; project: string };
  "agent.removed": { agent: string; project: string };
}
export type Action = keyof ActivityDetails;
export type ActivityEntry = {
  [A in Action]: { action: A; detail: ActivityDetails[A]; at: string; by: string | null };
}[Action];

export const logged = <A extends Action>(
  { ports }: Context,
  organization: string,
  /** Null for the server itself. */
  person: string | null,
  action: A,
  detail: ActivityDetails[A],
): Statement =>
  sql`INSERT INTO activity (id, organization_id, at, person_id, action, detail)
      VALUES (${newId("act")}, ${organization}, ${ports.now().toISOString()}, ${person}, ${action},
              ${JSON.stringify(detail)})`;

export async function recentActivity({ ports }: Context, organization: string) {
  const rows = await all<{ action: string; detail: string; at: string; by: string | null }>(
    ports.db,
    sql`SELECT a.action, a.detail, a.at, p.name AS by FROM activity a
        LEFT JOIN auth_user p ON p.id = a.person_id
        WHERE a.organization_id = ${organization} ORDER BY a.at DESC, a.id LIMIT 100`,
  );
  return rows.map((row) => ({ ...row, detail: JSON.parse(row.detail) }) as ActivityEntry);
}
