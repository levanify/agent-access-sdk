/** Projects connected to this server: Whiteboard, Sites and so on. Only the operator connects one. */

import { type ProjectInput, type ProjectKind, SCOPES, type Scope } from "@agent-access/client";
import { Effect } from "effect";
import { isLocalHost } from "../config.ts";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, realTime } from "../host.ts";
import type { Statement } from "../ports.ts";

import { storedTexts } from "../stored.ts";
import { hashToken, newId, newToken } from "../tokens.ts";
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
  scopes: onlyScopes(storedTexts(row.scopes)),
  standard: row.standard === null ? null : onlyScopes(storedTexts(row.standard)),
});
export const onlyScopes = (list: readonly string[]) =>
  SCOPES.filter((scope) => list.includes(scope));

export const requireOperator = Effect.fn("projects.requireOperator")(function* (person: Account) {
  if (!person.operator)
    return yield* refused("forbidden", "Only the operator of this server can do this.");
});

export const projects = Effect.fn("projects.projects")(function* () {
  const rows = yield* all<ProjectRow>(sql`SELECT * FROM projects ORDER BY LOWER(name), id`);
  return rows.map(toProject);
});
export const projectOf = Effect.fn("projects.projectOf")(function* (resource: string) {
  const row = yield* first<ProjectRow>(sql`SELECT * FROM projects WHERE resource = ${resource}`);
  return row && toProject(row);
});

/** Kit, when it is connected to this server. */
export const gatewayOf = Effect.fn("projects.gatewayOf")(function* () {
  const row = yield* first<ProjectRow>(sql`SELECT * FROM projects WHERE kind = 'gateway'`);
  return row && toProject(row);
});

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

const readAddress = Effect.fnUntraced(function* (text: string, what: string) {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  const local = url && isLocalHost(url.hostname);
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && local)) || url.hash)
    return yield* refused("invalid", `${what} must be a full https:// address.`);
  return url;
});

/** As Kit wants it, which would not call any other. */
const readResource = Effect.fnUntraced(function* (text: string) {
  const url = URL.canParse(text) ? new URL(text) : null;
  const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const secure = url?.protocol === "https:" || (url?.protocol === "http:" && local);
  if (!url || !secure || url.username || url.password || url.search || url.hash)
    return yield* refused(
      "invalid",
      "Its MCP address must be written like https://tables.example.com/mcp, without a name, password, ? or #. Only on localhost, 127.0.0.1 and [::1] can it be http://.",
    );
  return url.href;
});

/** With where each takes people back to, which only the operator needs to see. */
export const projectsInFull = Effect.fn("projects.projectsInFull")(function* () {
  const rows = yield* all<ProjectRow & { redirect_uris: string }>(
    sql`SELECT p.*, c.redirect_uris FROM projects p JOIN auth_oauth_client c ON c.client_id = p.id
        ORDER BY LOWER(p.name), p.id`,
  );
  return rows.map((row) => {
    const { handle, standard, ...project } = toProject(row);
    const [callback = ""] = storedTexts(row.redirect_uris);
    const given = { handle: handle ?? undefined, standard: standard ?? undefined };
    return { ...project, ...given, callback };
  });
});

/** Tools of Kit itself, and of products whose old panels call them without a handle, begin with these. */
const RESERVED = ["kit", "open", "cut", "comment", "start", "render", "inspect", "load"];
/** One word, because what follows the first `_` in the name of a tool is the product's own name. */
const readHandle = Effect.fnUntraced(function* (text: string) {
  if (!/^[a-z][a-z0-9]{1,19}$/.test(text) || RESERVED.includes(text))
    return yield* refused(
      "invalid",
      `A handle is 2 to 20 small letters and digits, begins with a letter, and is none of: ${RESERVED.join(", ")}.`,
    );
  return text;
});
/** Two boards can be connected at once, so the second becomes `boards2`. */
export const freeHandle = Effect.fn("projects.freeHandle")(function* (name: string) {
  const plain = name
    .toLowerCase()
    .replace(/^agent\s+/, "")
    .replace(/[^a-z0-9]/g, "");
  const word =
    /^[a-z][a-z0-9]/.test(plain) && !RESERVED.includes(plain) ? plain.slice(0, 16) : "product";
  const taken = new Set((yield* projects()).map(({ handle }) => handle));
  for (let count = 1; ; count++) {
    const handle = count === 1 ? word : `${word}${count}`;
    if (!taken.has(handle)) return handle;
  }
});
type Unique = Pick<Project, "resource" | "handle" | "kind">;
/** Decides about `requireFree` in the transaction. */
const isFree = (id: string, { resource, handle, kind }: Unique) =>
  guard(sql`NOT EXISTS (SELECT 1 FROM projects WHERE id <> ${id} AND (resource = ${resource}
              OR handle = ${handle} OR (kind = 'gateway' AND kind = ${kind})))`);
/** Says which of the unique things somebody else has. */
const requireFree = Effect.fnUntraced(function* (id: string, { resource, handle, kind }: Unique) {
  const others = (yield* projects()).filter((one) => one.id !== id);
  if (resource && others.some((one) => one.resource === resource))
    return yield* refused("conflict", "Another project has this MCP address.");
  if (handle && others.some((one) => one.handle === handle))
    return yield* refused("conflict", `Another project has the handle "${handle}".`);
  if (kind === "gateway" && others.some((one) => one.kind === "gateway"))
    return yield* refused("conflict", "This server has a gateway already.");
});
/** When somebody took one of them after `requireFree` looked. */
const taken = (id: string, wanted: Unique) => () =>
  Effect.as(
    requireFree(id, wanted),
    refused("conflict", "Somebody changed the projects just now. Try again."),
  );

/** What `before` has already stays as it is, also when nobody could choose it now. */
const readProject = Effect.fnUntraced(function* (input: ProjectInput, before?: Project) {
  const name = yield* readName(input.name, "the project", 60);
  const url = yield* readAddress(input.url, "Its address");
  const callback = yield* readAddress(input.callback, "Its sign-in address");
  if (callback.origin !== url.origin)
    return yield* refused(
      "invalid",
      "Its sign-in address must be on the same host as the project.",
    );
  const address = input.resource?.trim();
  const resource = !address
    ? null
    : address === before?.resource
      ? address
      : yield* readResource(address);
  const scopes = onlyScopes(input.scopes);
  if (resource && !scopes.length)
    return yield* refused("invalid", "Choose what agents may be allowed to do in it.");
  return { name, url: url.href, callback: callback.href, resource, scopes };
});
const addResource = Effect.fnUntraced(function* (
  resource: string,
  name: string,
  scopes: Scope[],
  at: string,
) {
  return sql`INSERT INTO auth_oauth_resource (id, identifier, name, allowed_scopes, disabled, created_at, updated_at)
      VALUES (${yield* newId("res")}, ${resource}, ${name}, ${JSON.stringify([...scopes, "offline_access"])}, 0, ${at}, ${at})`;
});

export const connectProject = Effect.fn("projects.connectProject")(function* (
  by: Account,
  input: ProjectInput,
) {
  yield* requireOperator(by);
  const { name, url, callback, resource, scopes } = yield* readProject(input);
  const id = yield* newId(PREFIX);
  const secret = yield* newToken("secret");
  const hash = yield* hashToken(secret);
  const at = (yield* currentTime).toISOString();
  // better-auth's rows go by the real clock.
  const real = (yield* realTime).toISOString();
  const kind = input.kind ?? "work";
  const handle = !resource
    ? null
    : input.handle
      ? yield* readHandle(input.handle)
      : yield* freeHandle(name);
  const unique = { resource, handle, kind };
  yield* requireFree(id, unique);
  const statements = [
    isFree(id, unique),
    sql`INSERT INTO projects (id, name, url, resource, scopes, secret_hash, created_at, kind, handle)
        VALUES (${id}, ${name}, ${url}, ${resource}, ${JSON.stringify(scopes)}, ${hash}, ${at}, ${kind}, ${handle})`,
    sql`INSERT INTO auth_oauth_client (id, client_id, client_secret, name, redirect_uris, scopes, grant_types,
          response_types, application_type, skip_consent, require_pkce, disabled, created_at, updated_at)
        VALUES (${yield* newId("cli")}, ${id}, ${hash}, ${name}, ${JSON.stringify([callback])},
          ${JSON.stringify(["openid", "profile", "email"])}, ${JSON.stringify(["authorization_code"])},
          ${JSON.stringify(["code"])}, 'web', 1, 1, 0, ${real}, ${real})`,
    ...(resource ? [yield* addResource(resource, name, scopes, real)] : []),
  ];
  yield* guarded(statements, taken(id, unique));
  return { id, secret };
});

export const projectById = Effect.fn("projects.projectById")(function* (id: string) {
  const row = yield* first<ProjectRow>(sql`SELECT * FROM projects WHERE id = ${id}`);
  if (!row) return yield* refused("not_found", "There is no such project.");
  return toProject(row);
});

/**
 * Agents stay connected, and can do no more than the project now offers. Tokens are for one address, so
 * with another MCP address they connect again.
 */
export const updateProject = Effect.fn("projects.updateProject")(function* (
  by: Account,
  id: string,
  input: ProjectInput,
) {
  yield* requireOperator(by);
  const before = yield* projectById(id);
  const { name, url, callback, resource, scopes } = yield* readProject(input, before);
  const kind = input.kind ?? before.kind;
  const handle = !resource
    ? null
    : input.handle && input.handle !== before.handle
      ? yield* readHandle(input.handle)
      : (before.handle ?? (yield* freeHandle(name)));
  const unique = { resource, handle, kind };
  yield* requireFree(id, unique);
  const real = (yield* realTime).toISOString();
  const allowed = JSON.stringify([...scopes, "offline_access"]);
  const address: Statement[] =
    before.resource && resource
      ? [
          sql`UPDATE auth_oauth_resource SET identifier = ${resource}, name = ${name},
                allowed_scopes = ${allowed}, updated_at = ${real} WHERE identifier = ${before.resource}`,
        ]
      : [
          sql`DELETE FROM auth_oauth_resource WHERE identifier = ${before.resource ?? ""}`,
          ...(resource ? [yield* addResource(resource, name, scopes, real)] : []),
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
  yield* guarded(statements, taken(id, unique));
});

/** For a secret that was lost, or that somebody saw. The one before stops working at once. */
export const replaceSecret = Effect.fn("projects.replaceSecret")(function* (
  by: Account,
  id: string,
) {
  yield* requireOperator(by);
  yield* projectById(id);
  const secret = yield* newToken("secret");
  const hash = yield* hashToken(secret);
  yield* batch([
    sql`UPDATE projects SET secret_hash = ${hash} WHERE id = ${id}`,
    sql`UPDATE auth_oauth_client SET client_secret = ${hash} WHERE client_id = ${id}`,
  ]);
  return secret;
});

/** Nobody can sign in to it any more, and agents lose their connections. Its own data stays. */
export const disconnectProject = Effect.fn("projects.disconnectProject")(function* (
  by: Account,
  id: string,
) {
  yield* requireOperator(by);
  yield* batch([
    sql`DELETE FROM connections WHERE project_id = ${id} OR client_id = ${id}`,
    sql`DELETE FROM product_permits WHERE project_id = ${id}`,
    sql`DELETE FROM auth_oauth_resource
        WHERE identifier = (SELECT resource FROM projects WHERE id = ${id})`,
    sql`DELETE FROM auth_oauth_client WHERE client_id = ${id}`,
    sql`DELETE FROM projects WHERE id = ${id}`,
  ]);
});

/** The project that makes this request, or null. */
export const authenticate = Effect.fn("projects.authenticate")(function* (request: Request) {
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
  const row = yield* first<ProjectRow>(
    sql`SELECT * FROM projects WHERE id = ${id} AND secret_hash = ${yield* hashToken(secret)}`,
  );
  return row && toProject(row);
});
