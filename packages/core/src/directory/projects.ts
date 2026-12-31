/** Projects connected to this server: Whiteboard, Sites and so on. Only the operator connects one. */

import {
  AccessError,
  type ConnectedProject,
  type ProjectInput,
  type ProjectKind,
  SCOPES,
  type Scope,
} from "@agent-access/client";
import { isLocalHost } from "../config.ts";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { hashToken, newId, newToken } from "../ids.ts";
import type { Context, Statement } from "../ports.ts";
import { type Account, readName } from "./people.ts";

export interface Project {
  id: string;
  name: string;
  url: string;
  /** Address of its MCP server. Null when agents cannot use it. */
  resource: string | null;
  scopes: Scope[];
  kind: ProjectKind;
  /** What the names of its tools begin with in Kit. */
  handle: string | null;
  /** What each new organization may do with it in Kit. Null when new ones do not get it. */
  standard: Scope[] | null;
}
interface ProjectRow extends Omit<Project, "scopes" | "standard"> {
  scopes: string;
  standard: string | null;
  secret_hash: string;
}
const toProject = (row: ProjectRow): Project => ({
  ...{ id: row.id, name: row.name, url: row.url, resource: row.resource },
  ...{ kind: row.kind, handle: row.handle },
  scopes: onlyScopes(JSON.parse(row.scopes) as string[]),
  standard: row.standard === null ? null : onlyScopes(JSON.parse(row.standard) as string[]),
});
export const onlyScopes = (list: readonly string[]) =>
  SCOPES.filter((scope) => list.includes(scope));

export const requireOperator = (person: Account) => {
  if (!person.operator)
    throw new AccessError("forbidden", "Only the operator of this server can do this.");
};

export async function projects({ ports }: Context): Promise<Project[]> {
  const rows = await all<ProjectRow>(
    ports.db,
    sql`SELECT * FROM projects ORDER BY LOWER(name), id`,
  );
  return rows.map(toProject);
}
export async function projectOf({ ports }: Context, resource: string): Promise<Project | null> {
  const row = await first<ProjectRow>(
    ports.db,
    sql`SELECT * FROM projects WHERE resource = ${resource}`,
  );
  return row && toProject(row);
}

/** Kit, when it is connected to this server. */
export async function gatewayOf({ ports }: Context): Promise<Project | null> {
  const row = await first<ProjectRow>(ports.db, sql`SELECT * FROM projects WHERE kind = 'gateway'`);
  return row && toProject(row);
}

/** The one whose MCP address this is, or is below: a project can have an address for each workspace. */
export function projectAt(all: readonly Project[], address: string): Project | undefined {
  const url = URL.canParse(address) ? new URL(address) : null;
  const holds = ({ resource }: Project) => {
    if (!url || !resource) return false;
    const { origin, pathname } = new URL(resource);
    return url.origin === origin && `${url.pathname}/`.startsWith(pathname.replace(/\/?$/, "/"));
  };
  return (
    all.find(({ resource }) => resource === address) ??
    all.filter(holds).sort((a, b) => (b.resource?.length ?? 0) - (a.resource?.length ?? 0))[0]
  );
}

/** Part of the batch that makes an organization. Does nothing when it was there already. */
export const standardPermits = (organization: string): Statement =>
  sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
      SELECT p.id, 'organization:' || o.id, o.id, p.standard FROM projects p, organizations o
      WHERE o.id = ${organization} AND p.standard IS NOT NULL`;

/** Each starts with this, which no client that registered itself has. */
const PREFIX = "project";
export const isProjectId = (clientId: string) => clientId.startsWith(`${PREFIX}_`);

function readAddress(text: string, what: string): URL {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  const local = url && isLocalHost(url.hostname);
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && local)) || url.hash)
    throw new AccessError("invalid", `${what} must be a full https:// address.`);
  return url;
}

/** As Kit wants it, which would not call any other. */
function readResource(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null;
  const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const secure = url?.protocol === "https:" || (url?.protocol === "http:" && local);
  if (!url || !secure || url.username || url.password || url.search || url.hash)
    throw new AccessError(
      "invalid",
      "Its MCP address must be written like https://tables.example.com/mcp, without a name, password, ? or #. Only on localhost, 127.0.0.1 and [::1] can it be http://.",
    );
  return url.href;
}

/** With where each takes people back to, which only the operator needs to see. */
export async function projectsInFull({ ports }: Context): Promise<ConnectedProject[]> {
  const rows = await all<ProjectRow & { redirect_uris: string }>(
    ports.db,
    sql`SELECT p.*, c.redirect_uris FROM projects p JOIN auth_oauth_client c ON c.client_id = p.id
        ORDER BY LOWER(p.name), p.id`,
  );
  return rows.map((row) => {
    const { handle, standard, ...project } = toProject(row);
    const [callback = ""] = JSON.parse(row.redirect_uris) as string[];
    const given = { handle: handle ?? undefined, standard: standard ?? undefined };
    return { ...project, ...given, callback };
  });
}

/** Tools of Kit itself, and of products whose old panels call them without a handle, begin with these. */
const RESERVED = ["kit", "open", "cut", "comment", "start", "render", "inspect", "load"];
/** One word, because what follows the first `_` in the name of a tool is the product's own name. */
function readHandle(text: string): string {
  if (!/^[a-z][a-z0-9]{1,19}$/.test(text) || RESERVED.includes(text))
    throw new AccessError(
      "invalid",
      `A handle is 2 to 20 small letters and digits, begins with a letter, and is none of: ${RESERVED.join(", ")}.`,
    );
  return text;
}
/** Two boards can be connected at once, so the second becomes `boards2`. */
export async function freeHandle(ctx: Context, name: string): Promise<string> {
  const plain = name
    .toLowerCase()
    .replace(/^agent\s+/, "")
    .replace(/[^a-z0-9]/g, "");
  const word =
    /^[a-z][a-z0-9]/.test(plain) && !RESERVED.includes(plain) ? plain.slice(0, 16) : "product";
  const taken = new Set((await projects(ctx)).map(({ handle }) => handle));
  for (let count = 1; ; count++) {
    const handle = count === 1 ? word : `${word}${count}`;
    if (!taken.has(handle)) return handle;
  }
}
type Unique = Pick<Project, "resource" | "handle" | "kind">;
/** Decides about `requireFree` in the transaction. */
const isFree = (id: string, { resource, handle, kind }: Unique) =>
  guard(sql`NOT EXISTS (SELECT 1 FROM projects WHERE id <> ${id} AND (resource = ${resource}
              OR handle = ${handle} OR (kind = 'gateway' AND kind = ${kind})))`);
/** Says which of the unique things somebody else has. */
async function requireFree(ctx: Context, id: string, { resource, handle, kind }: Unique) {
  const others = (await projects(ctx)).filter((one) => one.id !== id);
  if (resource && others.some((one) => one.resource === resource))
    throw new AccessError("conflict", "Another project has this MCP address.");
  if (handle && others.some((one) => one.handle === handle))
    throw new AccessError("conflict", `Another project has the handle "${handle}".`);
  if (kind === "gateway" && others.some((one) => one.kind === "gateway"))
    throw new AccessError("conflict", "This server has a gateway already.");
}
/** When somebody took one of them after `requireFree` looked. */
const taken = (ctx: Context, id: string, wanted: Unique) => async () => {
  await requireFree(ctx, id, wanted);
  return new AccessError("conflict", "Somebody changed the projects just now. Try again.");
};

/** What `before` has already stays as it is, also when nobody could choose it now. */
function readProject(input: ProjectInput, before?: Project) {
  const name = readName(input.name, "the project", 60);
  const url = readAddress(input.url, "Its address");
  const callback = readAddress(input.callback, "Its sign-in address");
  if (callback.origin !== url.origin)
    throw new AccessError(
      "invalid",
      "Its sign-in address must be on the same host as the project.",
    );
  const address = input.resource?.trim();
  const resource = !address ? null : address === before?.resource ? address : readResource(address);
  const scopes = onlyScopes(input.scopes);
  if (resource && !scopes.length)
    throw new AccessError("invalid", "Choose what agents may be allowed to do in it.");
  return { name, url: url.href, callback: callback.href, resource, scopes };
}
const addResource = (resource: string, name: string, scopes: Scope[], at: string) =>
  sql`INSERT INTO auth_oauth_resource (id, identifier, name, allowed_scopes, disabled, created_at, updated_at)
      VALUES (${newId("res")}, ${resource}, ${name}, ${JSON.stringify([...scopes, "offline_access"])}, 0, ${at}, ${at})`;

export async function connectProject(
  ctx: Context,
  by: Account,
  input: ProjectInput,
): Promise<{ id: string; secret: string }> {
  requireOperator(by);
  const { name, url, callback, resource, scopes } = readProject(input);
  const id = newId(PREFIX);
  const secret = newToken("secret");
  const hash = await hashToken(secret);
  const at = ctx.ports.now().toISOString();
  // better-auth's rows go by the real clock.
  const real = new Date().toISOString();
  const kind = input.kind ?? "work";
  const handle = !resource
    ? null
    : input.handle
      ? readHandle(input.handle)
      : await freeHandle(ctx, name);
  const unique = { resource, handle, kind };
  await requireFree(ctx, id, unique);
  const statements = [
    isFree(id, unique),
    sql`INSERT INTO projects (id, name, url, resource, scopes, secret_hash, created_at, kind, handle)
        VALUES (${id}, ${name}, ${url}, ${resource}, ${JSON.stringify(scopes)}, ${hash}, ${at}, ${kind}, ${handle})`,
    sql`INSERT INTO auth_oauth_client (id, client_id, client_secret, name, redirect_uris, scopes, grant_types,
          response_types, application_type, skip_consent, require_pkce, disabled, created_at, updated_at)
        VALUES (${newId("cli")}, ${id}, ${hash}, ${name}, ${JSON.stringify([callback])},
          ${JSON.stringify(["openid", "profile", "email"])}, ${JSON.stringify(["authorization_code"])},
          ${JSON.stringify(["code"])}, 'web', 1, 1, 0, ${real}, ${real})`,
    ...(resource ? [addResource(resource, name, scopes, real)] : []),
  ];
  await guarded(ctx.ports.db, statements, taken(ctx, id, unique));
  return { id, secret };
}

export async function projectById({ ports }: Context, id: string): Promise<Project> {
  const row = await first<ProjectRow>(ports.db, sql`SELECT * FROM projects WHERE id = ${id}`);
  if (!row) throw new AccessError("not_found", "There is no such project.");
  return toProject(row);
}

/**
 * Agents stay connected, and can do no more than the project now offers. Tokens are for one address, so
 * with another MCP address they connect again.
 */
export async function updateProject(
  ctx: Context,
  by: Account,
  id: string,
  input: ProjectInput,
): Promise<void> {
  requireOperator(by);
  const before = await projectById(ctx, id);
  const { name, url, callback, resource, scopes } = readProject(input, before);
  const kind = input.kind ?? before.kind;
  const handle = !resource
    ? null
    : input.handle && input.handle !== before.handle
      ? readHandle(input.handle)
      : (before.handle ?? (await freeHandle(ctx, name)));
  const unique = { resource, handle, kind };
  await requireFree(ctx, id, unique);
  const real = new Date().toISOString();
  const allowed = JSON.stringify([...scopes, "offline_access"]);
  const address: Statement[] =
    before.resource && resource
      ? [
          sql`UPDATE auth_oauth_resource SET identifier = ${resource}, name = ${name},
                allowed_scopes = ${allowed}, updated_at = ${real} WHERE identifier = ${before.resource}`,
        ]
      : [
          sql`DELETE FROM auth_oauth_resource WHERE identifier = ${before.resource ?? ""}`,
          ...(resource ? [addResource(resource, name, scopes, real)] : []),
        ];
  const statements = [
    isFree(id, unique),
    sql`UPDATE projects SET name = ${name}, url = ${url}, resource = ${resource},
          scopes = ${JSON.stringify(scopes)}, kind = ${kind}, handle = ${handle} WHERE id = ${id}`,
    sql`UPDATE auth_oauth_client SET name = ${name}, redirect_uris = ${JSON.stringify([callback])},
          updated_at = ${real} WHERE client_id = ${id}`,
    ...address,
    // Its admins could read what agents did in it until now.
    ...(kind === "personal"
      ? [sql`UPDATE agent_actions SET action = 'private', item = NULL WHERE project_id = ${id}`]
      : []),
  ];
  await guarded(ctx.ports.db, statements, taken(ctx, id, unique));
}

/** For a secret that was lost, or that somebody saw. The one before stops working at once. */
export async function replaceSecret(ctx: Context, by: Account, id: string): Promise<string> {
  requireOperator(by);
  await projectById(ctx, id);
  const secret = newToken("secret");
  const hash = await hashToken(secret);
  await ctx.ports.db.batch([
    sql`UPDATE projects SET secret_hash = ${hash} WHERE id = ${id}`,
    sql`UPDATE auth_oauth_client SET client_secret = ${hash} WHERE client_id = ${id}`,
  ]);
  return secret;
}

/** Nobody can sign in to it any more, and agents lose their connections. Its own data stays. */
export async function disconnectProject(ctx: Context, by: Account, id: string): Promise<void> {
  requireOperator(by);
  await ctx.ports.db.batch([
    sql`DELETE FROM connections WHERE project_id = ${id} OR client_id = ${id}`,
    sql`DELETE FROM product_permits WHERE project_id = ${id}`,
    sql`DELETE FROM auth_oauth_resource
        WHERE identifier = (SELECT resource FROM projects WHERE id = ${id})`,
    sql`DELETE FROM auth_oauth_client WHERE client_id = ${id}`,
    sql`DELETE FROM projects WHERE id = ${id}`,
  ]);
}

/** The project that makes this request, or null. */
export async function authenticate({ ports }: Context, request: Request): Promise<Project | null> {
  const encoded = /^Basic +([A-Za-z0-9+/=]+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!encoded) return null;
  let id: string;
  let secret: string;
  try {
    [id = "", secret = ""] = atob(encoded).split(":");
  } catch {
    return null;
  }
  // Found by the hash of a long random secret, so timing reveals nothing about it.
  const row = await first<ProjectRow>(
    ports.db,
    sql`SELECT * FROM projects WHERE id = ${id} AND secret_hash = ${await hashToken(secret)}`,
  );
  return row && toProject(row);
}
