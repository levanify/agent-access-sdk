/** Agents a person has let into a project, by consent or with a key. */
import {
  AccessError,
  type AgentIdentity,
  type Pass,
  type Reachable,
  type Scope,
} from "@agent-access/client";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { hashToken, newId, newToken } from "../ids.ts";
import type { Context, Statement } from "../ports.ts";
import { logged } from "./activity.ts";
import { identityOf } from "./identity.ts";
import { roleIn } from "./organizations.ts";
import { type Account, readName } from "./people.ts";
import { onlyScopes, type Project, projectOf, projects } from "./projects.ts";

const KEY_PREFIX = "aak";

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
    const available = await availableProducts(ctx, person.id, allowed.organization);
    const all = allowed.targets.includes("*") && available.some((p) => !p.personal);
    const selected = available.flatMap((p) =>
      allowed.targets?.includes(p.id) && (p.personal || !all)
        ? [p.personal ? `private:${p.id}` : p.id]
        : [],
    );
    if (all) selected.push("*");
    if (!available.length || !selected.length)
      throw new AccessError("forbidden", "Choose a product available in this organization.");
    targets = JSON.stringify(selected.sort());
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

interface Found {
  id: string;
  person_id: string;
  organization_id: string | null;
  name: string;
  allowed: string;
  /** What the token itself was issued for, which can be less. */
  asked: string;
  last_used_at: string | null;
}

/**
 * Whom a token speaks for, if it was given out for this project. Joined to the connection, so it is
 * worth nothing once that is gone and can do no more than the person's latest answer.
 */
export async function agentOf(
  ctx: Context,
  project: Project,
  token: string,
): Promise<AgentIdentity | null> {
  const hash = await hashToken(token);
  if (token.startsWith("kit_")) return delegatedAgent(ctx, project, hash);
  return directAgent(ctx, project, hash, token.startsWith(`${KEY_PREFIX}_`));
}

async function directAgent(
  ctx: Context,
  project: Project,
  hash: string,
  key: boolean,
): Promise<AgentIdentity | null> {
  const { db } = ctx.ports;
  const row = key
    ? await first<Found>(
        db,
        sql`SELECT id, person_id, organization_id, name, scopes AS allowed, scopes AS asked, last_used_at
            FROM connections WHERE key_hash = ${hash} AND project_id = ${project.id}`,
      )
    : await first<Found>(
        db,
        sql`SELECT c.id, c.person_id, c.organization_id, c.name, c.scopes AS allowed, t.scopes AS asked, c.last_used_at
            FROM auth_oauth_access_token t
            JOIN connections c ON c.client_id = t.client_id AND c.person_id = t.user_id
            WHERE t.token = ${hash} AND c.project_id = ${project.id}
              AND t.resources = ${JSON.stringify([project.resource])}
              AND t.revoked IS NULL AND t.expires_at > ${new Date().toISOString()}
              AND t.confirmation IS NULL`, // bound to a key the caller would have to prove
      );
  if (!row) return null;
  const identity = await identityOf(ctx, row.person_id, { organization: row.organization_id });
  // They left the organization the agent worked for.
  if (!identity || (row.organization_id && !identity.organizations.length)) return null;
  touch(ctx, row);
  const [allowed, asked] = [row.allowed, row.asked].map((text) => JSON.parse(text) as string[]);
  return {
    ...identity,
    agent: { id: row.id, name: row.name },
    // A project can offer less than when the person allowed it.
    scopes: project.scopes.filter((scope) => allowed?.includes(scope) && asked?.includes(scope)),
    organization: row.organization_id,
  };
}

function touch({ ports }: Context, { id, last_used_at }: Found) {
  const minuteAgo = new Date(ports.now().getTime() - 60_000).toISOString();
  if (last_used_at && last_used_at > minuteAgo) return;
  ports.defer(
    ports.db.batch([
      sql`UPDATE connections SET last_used_at = ${ports.now().toISOString()} WHERE id = ${id}`,
    ]),
  );
}

function permits(ctx: Context, target: string, principals: readonly string[], scope: Scope) {
  return ctx.config.kit?.grants.some(
    (g) =>
      g.target === target &&
      g.scopes.includes(scope) &&
      principals.some((p) => g.principals.includes(p)),
  );
}

export async function availableProducts(ctx: Context, person: string, organization?: string) {
  const identity = await identityOf(ctx, person, organization ? { organization } : undefined);
  if (!identity) return [];
  const policy = ctx.config.kit;
  return (await projects(ctx))
    .filter(
      (p) =>
        p.resource &&
        p.id !== ctx.config.kit?.gateway &&
        p.scopes.includes("read") &&
        permits(ctx, p.id, identity.principals, "read"),
    )
    .map((p) => ({ ...p, personal: policy?.personal?.includes(p.id) === true }));
}

/** Keep each organization's defaults separate even when the same person belongs to both. */
export async function productChoices(
  ctx: Context,
  person: string,
  organizations: { id: string; name: string }[],
) {
  const choices = [];
  for (const org of organizations) {
    const products = await availableProducts(ctx, person, org.id);
    if (products.length) choices.push({ ...org, products });
  }
  return choices;
}
export function chosenProducts(form: URLSearchParams) {
  const org = form.get("organization");
  const suffix = form.has("grouped") ? "." + org : "";
  return [
    ...form.getAll("product" + suffix).filter((id) => id !== "*"),
    ...(form.get("allProducts" + suffix) === "yes" ? ["*"] : []),
  ];
}

async function permitted(ctx: Context, gateway: Project, target: Project, sourceHash: string) {
  const policy = ctx.config.kit;
  if (!policy || gateway.id !== policy.gateway || gateway.id === target.id) return null;
  const who = await directAgent(ctx, gateway, sourceHash, false);
  if (!who?.organization) return null;
  const connection = await first<{ kit_targets: string }>(
    ctx.ports.db,
    sql`SELECT kit_targets FROM connections WHERE id=${who.agent.id}`,
  );
  if (!connection) return null;
  const allowed = JSON.parse(connection.kit_targets) as string[];
  const personal = policy.personal?.includes(target.id) === true;
  if (
    personal
      ? !allowed.includes(`private:${target.id}`)
      : !allowed.includes("*") && !allowed.includes(target.id)
  )
    return null;
  const scopes = who.scopes.filter(
    (scope) => target.scopes.includes(scope) && permits(ctx, target.id, who.principals, scope),
  );
  return scopes.includes("read") ? { ...who, scopes, kit: { personal } } : null;
}

export async function delegate(
  ctx: Context,
  gateway: Project,
  input: { token: string; resource: string },
): Promise<Pass & { scopes: Scope[]; personal: boolean }> {
  const target = await projectOf(ctx, input.resource);
  const source = await hashToken(input.token);
  const who = target && (await permitted(ctx, gateway, target, source));
  if (!target || !who)
    throw new AccessError("forbidden", "This connection cannot use that product.");
  const token = newToken("kit");
  const now = Date.now();
  const expiresAt = new Date(now + 60_000).toISOString();
  await ctx.ports.db.batch([
    sql`DELETE FROM kit_passes WHERE expires_at <= ${new Date(now).toISOString()}`,
    sql`INSERT INTO kit_passes (token_hash,source_hash,connection_id,target_id,scopes,expires_at)
      VALUES (${await hashToken(token)},${source},${who.agent.id},${target.id},${JSON.stringify(who.scopes)},${expiresAt})`,
  ]);
  return { token, expiresAt, scopes: who.scopes, personal: who.kit.personal };
}

async function delegatedAgent(
  ctx: Context,
  target: Project,
  hash: string,
): Promise<AgentIdentity | null> {
  if (!ctx.config.kit) return null;
  const pass = await first<{ source_hash: string; connection_id: string; scopes: string }>(
    ctx.ports.db,
    sql`SELECT source_hash,connection_id,scopes FROM kit_passes WHERE token_hash=${hash}
      AND target_id=${target.id} AND expires_at > ${new Date().toISOString()}`,
  );
  if (!pass) return null;
  const gateway = (await projects(ctx)).find((p) => p.id === ctx.config.kit?.gateway);
  const who = gateway && (await permitted(ctx, gateway, target, pass.source_hash));
  if (!who || who.agent.id !== pass.connection_id) return null;
  const issued = JSON.parse(pass.scopes) as string[];
  return { ...who, scopes: who.scopes.filter((s) => issued.includes(s)) };
}
