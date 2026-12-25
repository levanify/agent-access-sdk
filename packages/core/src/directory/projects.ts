/** Projects connected to this server: Whiteboard, Sites and so on. Only the operator connects one. */

import { AccessError, SCOPES, type Scope } from "@agent-access/client";
import { isLocalHost } from "../config.ts";
import { all, first, sql } from "../db/sql.ts";
import { hashToken, newId, newToken } from "../ids.ts";
import type { Context } from "../ports.ts";
import { type Account, readName } from "./people.ts";

export interface Project {
  id: string;
  name: string;
  url: string;
  /** Address of its MCP server. Null when agents cannot use it. */
  resource: string | null;
  scopes: Scope[];
}
interface ProjectRow extends Omit<Project, "scopes"> {
  scopes: string;
  secret_hash: string;
}
const toProject = ({ id, name, url, resource, scopes }: ProjectRow): Project => ({
  id,
  name,
  url,
  resource,
  scopes: onlyScopes(JSON.parse(scopes) as string[]),
});
export const onlyScopes = (list: readonly string[]) =>
  SCOPES.filter((scope) => list.includes(scope));

const requireOperator = (person: Account) => {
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

export async function connectProject(
  ctx: Context,
  by: Account,
  input: { name: string; url: string; callback: string; resource: string; scopes: string[] },
): Promise<{ id: string; secret: string }> {
  requireOperator(by);
  const name = readName(input.name, "the project", 60);
  const url = readAddress(input.url, "Its address");
  const callback = readAddress(input.callback, "Its sign-in address");
  if (callback.origin !== url.origin)
    throw new AccessError(
      "invalid",
      "Its sign-in address must be on the same host as the project.",
    );
  const resource = input.resource.trim()
    ? readAddress(input.resource, "Its MCP address").href
    : null;
  const scopes = onlyScopes(input.scopes);
  if (resource && !scopes.length)
    throw new AccessError("invalid", "Choose what agents may be allowed to do in it.");
  const id = newId(PREFIX);
  const secret = newToken("secret");
  const hash = await hashToken(secret);
  const at = ctx.ports.now().toISOString();
  // better-auth's rows go by the real clock.
  const real = new Date().toISOString();
  if (resource && (await projectOf(ctx, resource)))
    throw new AccessError("conflict", "Another project has this MCP address.");
  await ctx.ports.db.batch([
    sql`INSERT INTO projects (id, name, url, resource, scopes, secret_hash, created_at)
        VALUES (${id}, ${name}, ${url.href}, ${resource}, ${JSON.stringify(scopes)}, ${hash}, ${at})`,
    sql`INSERT INTO auth_oauth_client (id, client_id, client_secret, name, redirect_uris, scopes, grant_types,
          response_types, application_type, skip_consent, require_pkce, disabled, created_at, updated_at)
        VALUES (${newId("cli")}, ${id}, ${hash}, ${name}, ${JSON.stringify([callback.href])},
          ${JSON.stringify(["openid", "profile", "email"])}, ${JSON.stringify(["authorization_code"])},
          ${JSON.stringify(["code"])}, 'web', 1, 1, 0, ${real}, ${real})`,
    ...(resource
      ? [
          sql`INSERT INTO auth_oauth_resource (id, identifier, name, allowed_scopes, disabled, created_at, updated_at)
              VALUES (${newId("res")}, ${resource}, ${name}, ${JSON.stringify([...scopes, "offline_access"])}, 0, ${real}, ${real})`,
        ]
      : []),
  ]);
  return { id, secret };
}

/** Nobody can sign in to it any more, and agents lose their connections. Its own data stays. */
export async function disconnectProject(ctx: Context, by: Account, id: string): Promise<void> {
  requireOperator(by);
  await ctx.ports.db.batch([
    sql`DELETE FROM connections WHERE project_id = ${id} OR client_id = ${id}`,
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
