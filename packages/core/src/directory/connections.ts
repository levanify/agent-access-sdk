/** Agents a person has let into a project, by consent or with a key. */
import { AccessError, type Pass, type Reachable, type Scope } from "@agent-access/client";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { hashToken, newId, newToken } from "../ids.ts";
import type { Context, Statement } from "../ports.ts";
import { logged } from "./activity.ts";
import { KEY_PREFIX } from "./agents.ts";
import { roleIn } from "./organizations.ts";
import { type Account, readName } from "./people.ts";
import { targetsOf } from "./products.ts";
import { onlyScopes, type Project, projects } from "./projects.ts";

export interface Connection {
  id: string;
  kind: "consent" | "key";
  name: string;
  project: string;
  /** Null for the person's own things. */
  organization: string | null;
  scopes: Scope[];
  lastUsedAt: string | null;
  products: string[];
}

export const clientLabel = (name: string | null) =>
  // Control and direction characters could make one name look like another.
  name?.replace(/\p{C}/gu, "").trim().slice(0, 60) || "Unnamed app";

export async function connectionsOf({ ports }: Context, person: string): Promise<Connection[]> {
  const rows = await all<
    Omit<Connection, "scopes" | "kind" | "products"> & {
      targets: string;
      scopes: string;
      key: string | null;
    }
  >(
    ports.db,
    sql`SELECT c.id, c.name, c.scopes, c.kit_targets AS targets, c.key_hash AS key, c.last_used_at AS "lastUsedAt",
               p.name AS project, o.name AS organization
        FROM connections c JOIN projects p ON p.id = c.project_id
        LEFT JOIN organizations o ON o.id = c.organization_id
        WHERE c.person_id = ${person} ORDER BY c.created_at DESC, c.id LIMIT 500`,
  );
  return rows.map(({ key, scopes, targets, ...row }) => ({
    products: JSON.parse(targets) as string[],
    ...row,
    kind: key ? "key" : "consent",
    scopes: onlyScopes(JSON.parse(scopes) as string[]),
  }));
}

interface Allowed {
  project: Project;
  organization: string | null;
  scopes: string[];
}
async function checked(ctx: Context, person: Account, allowed: Allowed): Promise<Scope[]> {
  if (allowed.organization && !(await roleIn(ctx, allowed.organization, person.id)))
    throw new AccessError("forbidden", "You are not in that organization any more.");
  const scopes = allowed.project.scopes.filter((scope) => allowed.scopes.includes(scope));
  if (!scopes.length)
    throw new AccessError("invalid", "Leave at least one thing checked that it may do, or cancel.");
  return scopes;
}
/** Holds when the person still belongs to the organization, at the moment of writing. */
const stillIn = (person: string, organization: string | null): Statement[] =>
  organization
    ? [
        guard(sql`EXISTS (SELECT 1 FROM memberships
                          WHERE organization_id = ${organization} AND person_id = ${person})`),
      ]
    : [];
const noted = (ctx: Context, person: Account, allowed: Allowed, agent: string): Statement[] =>
  allowed.organization
    ? [
        logged(ctx, allowed.organization, person.id, "agent.connected", {
          agent,
          project: allowed.project.name,
        }),
      ]
    : [];
const left = () => new AccessError("conflict", "Something changed meanwhile. Connect again.");

/**
 * The person's answer for one client and one project. A different answer replaces the one before, and
 * tokens from before stop working: otherwise one issued by a request under way would come back to life.
 * The same answer leaves them, so that one app can be connected to several addresses of a project.
 */
export async function allow(
  ctx: Context,
  person: Account,
  client: { id: string; name: string | null },
  allowed: Allowed & {
    /** It may go on without the person, by refreshing. */
    stays: boolean;
    targets?: string[];
  },
): Promise<Scope[]> {
  const scopes = await checked(ctx, person, allowed);
  const name = clientLabel(client.name);
  const theirs = sql`person_id = ${person.id} AND client_id = ${client.id} AND project_id = ${allowed.project.id}`;
  let targets = "[]";
  if (allowed.targets) {
    if (!allowed.organization || !scopes.includes("read"))
      throw new AccessError("invalid", "Choose an organization and allow reading.");
    targets = JSON.stringify(
      await targetsOf(ctx, person.id, allowed.organization, allowed.targets),
    );
  }
  const same = sql`kit_targets = ${targets} AND COALESCE(organization_id, '') = ${allowed.organization ?? ""} AND scopes = ${JSON.stringify(scopes)}`;
  const changed: Statement = {
    sql: `NOT EXISTS (SELECT 1 FROM connections WHERE ${theirs.sql} AND ${same.sql})`,
    params: [...(theirs.params ?? []), ...(same.params ?? [])],
  };
  const forgotten = forget(person.id, client.id, allowed.project.resource ?? "");
  await guarded(
    ctx.ports.db,
    [
      ...stillIn(person.id, allowed.organization),
      ...(allowed.stays ? forgotten.map((statement) => only(statement, changed)) : forgotten),
      {
        sql: `DELETE FROM connections WHERE ${theirs.sql} AND NOT (${same.sql})`,
        params: [...(theirs.params ?? []), ...(same.params ?? [])],
      },
      sql`INSERT INTO connections (id, person_id, project_id, organization_id, client_id, name, scopes, created_at, kit_targets)
          VALUES (${newId("con")}, ${person.id}, ${allowed.project.id}, ${allowed.organization},
                  ${client.id}, ${name}, ${JSON.stringify(scopes)}, ${ctx.ports.now().toISOString()}, ${targets})
          ON CONFLICT (person_id, client_id, project_id) DO NOTHING`,
      ...noted(ctx, person, allowed, name),
    ],
    left,
  );
  return scopes;
}

const only = ({ sql: text, params = [] }: Statement, condition: Statement): Statement => ({
  sql: `${text} AND ${condition.sql}`,
  params: [...params, ...(condition.params ?? [])],
});

/** Tokens and codes that a client got for one project. */
function forget(person: string, client: string, resource: string): Statement[] {
  const resources = JSON.stringify([resource]);
  const theirs = ["auth_oauth_access_token", "auth_oauth_refresh_token"].map((table) => ({
    sql: `DELETE FROM ${table} WHERE user_id = ? AND client_id = ? AND resources = ?`,
    params: [person, client, resources],
  }));
  // Codes are kept as JSON. REPLACE means "contains" in every database.
  const has = (text: string) => sql`REPLACE(value, ${text}, '') <> value`;
  const [user, app] = [
    has(`"userId":${JSON.stringify(person)}`),
    has(`"client_id":${JSON.stringify(client)}`),
  ];
  return [
    ...theirs,
    {
      sql: `DELETE FROM auth_verification WHERE ${user.sql} AND ${app.sql}`,
      params: [...(user.params ?? []), ...(app.params ?? [])],
    },
  ];
}

/** For agents that cannot open a browser. The key is shown this once. */
export async function createKey(
  ctx: Context,
  person: Account,
  allowed: Allowed & { name: string },
): Promise<string> {
  const scopes = await checked(ctx, person, allowed);
  const name = readName(allowed.name, "the key", 60);
  const key = newToken(KEY_PREFIX);
  await guarded(
    ctx.ports.db,
    [
      ...stillIn(person.id, allowed.organization),
      sql`INSERT INTO connections (id, person_id, project_id, organization_id, key_hash, name, scopes, created_at)
          VALUES (${newId("con")}, ${person.id}, ${allowed.project.id}, ${allowed.organization},
                  ${await hashToken(key)}, ${name}, ${JSON.stringify(scopes)}, ${ctx.ports.now().toISOString()})`,
      ...noted(ctx, person, allowed, name),
    ],
    left,
  );
  return key;
}

export async function removeConnection(ctx: Context, person: Account, id: string): Promise<void> {
  const row = await first<{
    client_id: string | null;
    organization_id: string | null;
    name: string;
    project: string;
    resource: string | null;
  }>(
    ctx.ports.db,
    sql`SELECT c.client_id, c.organization_id, c.name, p.name AS project, p.resource
        FROM connections c JOIN projects p ON p.id = c.project_id
        WHERE c.id = ${id} AND c.person_id = ${person.id}`,
  );
  if (!row) throw new AccessError("not_found", "That connection was already removed.");
  await ctx.ports.db.batch([
    ...(row.client_id ? forget(person.id, row.client_id, row.resource ?? "") : []),
    sql`DELETE FROM connections WHERE id = ${id}`,
    ...(row.organization_id
      ? [
          logged(ctx, row.organization_id, person.id, "agent.removed", {
            agent: row.name,
            project: row.project,
          }),
        ]
      : []),
  ]);
}

/** The other projects, and what this person lets `from` do in each. */
export async function reachableFor(
  ctx: Context,
  from: Project,
  person: string,
): Promise<Reachable[]> {
  const [everything, allowed] = await Promise.all([
    projects(ctx),
    all<{ project_id: string; organization_id: string | null; scopes: string }>(
      ctx.ports.db,
      sql`SELECT project_id, organization_id, scopes FROM connections
          WHERE person_id = ${person} AND client_id = ${from.id}`,
    ),
  ]);
  return everything.flatMap(({ id, name, resource, scopes }) => {
    if (!resource || id === from.id) return [];
    const row = allowed.find(({ project_id }) => project_id === id);
    return {
      ...{ name, resource, scopes },
      allowed: row
        ? {
            organization: row.organization_id,
            scopes: scopes.filter((scope) => (JSON.parse(row.scopes) as string[]).includes(scope)),
          }
        : null,
    };
  });
}

const PASS_MINUTES = 10;

/**
 * Lets one project work in another as an agent of a person who allowed it. It is an access token like
 * that of any other agent, so removing the connection ends it at once.
 */
export async function passFor(
  { ports }: Context,
  from: Project,
  { person, resource }: { person: string; resource: string },
): Promise<Pass> {
  const token = newToken("pass");
  // Tokens go by the real clock, as those of better-auth do.
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PASS_MINUTES * 60_000).toISOString();
  const [, made] = await ports.db.batch([
    sql`DELETE FROM auth_oauth_access_token
        WHERE user_id = ${person} AND client_id = ${from.id} AND expires_at < ${now.toISOString()}`,
    sql`INSERT INTO auth_oauth_access_token
          (id, token, client_id, user_id, resources, scopes, created_at, expires_at)
        SELECT ${newId("tok")}, ${await hashToken(token)}, c.client_id, c.person_id,
               ${JSON.stringify([resource])}, c.scopes, ${now.toISOString()}, ${expiresAt}
        FROM connections c JOIN projects p ON p.id = c.project_id
        WHERE c.person_id = ${person} AND c.client_id = ${from.id} AND p.resource = ${resource}`,
  ]);
  if (!made?.changes)
    throw new AccessError("forbidden", "This person has not allowed that. Send them to allow it.");
  return { token, expiresAt };
}
