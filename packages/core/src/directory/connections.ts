/** Agents a person has let into a project, by consent or with a key. */

import { Effect } from "effect";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, mustWin, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, realTime } from "../host.ts";
import type { Statement } from "../ports.ts";
import { storedTexts } from "../stored.ts";
import { isoAfter } from "../times.ts";
import { hashToken, newId, newToken } from "../tokens.ts";
import { logged } from "./activity.ts";
import { KEY_PREFIX } from "./agents.ts";
import { roleIn } from "./organizations.ts";
import { readName, unchanged } from "./people.ts";
import { targetsOf } from "./products.ts";
import { projects } from "./projects.ts";
import { clientLabel, onlyScopes } from "./rules.ts";
import type { Account, Connection, Project } from "./types.ts";

export const connectionsOf = Effect.fn("connections.connectionsOf")(function* (person: string) {
  const rows = yield* all<
    Omit<Connection, "scopes" | "kind" | "products"> & {
      targets: string;
      scopes: string;
      key: string | null;
    }
  >(
    sql`SELECT c.id, c.name, c.scopes, c.kit_targets AS targets, c.key_hash AS key, c.last_used_at AS "lastUsedAt",
               p.name AS project, o.name AS organization
        FROM connections c JOIN projects p ON p.id = c.project_id
        LEFT JOIN organizations o ON o.id = c.organization_id
        WHERE c.person_id = ${person} ORDER BY c.created_at DESC, c.id LIMIT 500`,
  );
  return rows.map(
    ({ key, scopes, targets, ...row }): Connection => ({
      products: storedTexts(targets),
      ...row,
      kind: key ? "key" : "consent",
      scopes: onlyScopes(storedTexts(scopes)),
    }),
  );
});

interface Allowed {
  project: Project;
  organization: string | null;
  scopes: string[];
}
const checked = Effect.fnUntraced(function* (person: Account, allowed: Allowed) {
  if (allowed.organization && !(yield* roleIn(allowed.organization, person.id)))
    return yield* refused("forbidden", "You are not in that organization any more.");
  const scopes = allowed.project.scopes.filter((scope) => allowed.scopes.includes(scope));
  if (!scopes.length)
    return yield* refused("invalid", "Leave at least one thing checked that it may do, or cancel.");
  return scopes;
});
/** At the moment of writing: the account is as it was, and the person still in the organization. */
const stillIn = (person: Account, organization: string | null): Statement[] => [
  unchanged(person),
  ...(organization
    ? [
        guard(sql`EXISTS (SELECT 1 FROM memberships
                          WHERE organization_id = ${organization} AND person_id = ${person.id})`),
      ]
    : []),
];
const noted = Effect.fnUntraced(function* (person: Account, allowed: Allowed, agent: string) {
  return allowed.organization
    ? [
        yield* logged(allowed.organization, person.id, "agent.connected", {
          agent,
          project: allowed.project.name,
        }),
      ]
    : [];
});
const left = () => refused("conflict", "Something changed meanwhile. Connect again.");

/**
 * The person's answer for one client and one project. A different answer replaces the one before, and
 * tokens from before stop working: otherwise one issued by a request under way would come back to life.
 * The same answer leaves them, so that one app can be connected to several addresses of a project.
 */
export const allow = Effect.fn("connections.allow")(function* (
  person: Account,
  client: { id: string; name: string | null },
  allowed: Allowed & {
    /** It may go on without the person, by refreshing. */
    stays: boolean;
    targets?: string[];
  },
) {
  const scopes = yield* checked(person, allowed);
  const name = clientLabel(client.name);
  const theirs = sql`person_id = ${person.id} AND client_id = ${client.id} AND project_id = ${allowed.project.id}`;
  let targets = "[]";
  if (allowed.targets) {
    if (!allowed.organization || !scopes.includes("read"))
      return yield* refused("invalid", "Choose an organization and allow reading.");
    targets = JSON.stringify(yield* targetsOf(person.id, allowed.organization, allowed.targets));
  }
  const same = sql`kit_targets = ${targets} AND COALESCE(organization_id, '') = ${allowed.organization ?? ""} AND scopes = ${JSON.stringify(scopes)}`;
  const changed: Statement = {
    sql: `NOT EXISTS (SELECT 1 FROM connections WHERE ${theirs.sql} AND ${same.sql})`,
    params: [...(theirs.params ?? []), ...(same.params ?? [])],
  };
  const forgotten = forget(person.id, client.id, allowed.project.resource ?? "");
  yield* guarded(
    [
      ...stillIn(person, allowed.organization),
      ...(allowed.stays ? forgotten.map((statement) => only(statement, changed)) : forgotten),
      {
        sql: `DELETE FROM connections WHERE ${theirs.sql} AND NOT (${same.sql})`,
        params: [...(theirs.params ?? []), ...(same.params ?? [])],
      },
      sql`INSERT INTO connections (id, person_id, project_id, organization_id, client_id, name, scopes, created_at, kit_targets)
          VALUES (${yield* newId("con")}, ${person.id}, ${allowed.project.id}, ${allowed.organization},
                  ${client.id}, ${name}, ${JSON.stringify(scopes)}, ${(yield* currentTime).toISOString()}, ${targets})
          ON CONFLICT (person_id, client_id, project_id) DO NOTHING`,
      ...(yield* noted(person, allowed, name)),
    ],
    left,
  );
  return scopes;
});

const only = ({ sql: text, params = [] }: Statement, condition: Statement): Statement => ({
  sql: `${text} AND ${condition.sql}`,
  params: [...params, ...(condition.params ?? [])],
});

/** Whether this person allows this client to use the project at this address. */
export const isAllowed = (person: string, client: string, resource: string) =>
  sql`EXISTS (SELECT 1 FROM connections c JOIN projects p ON p.id = c.project_id
              WHERE c.person_id = ${person} AND c.client_id = ${client} AND p.resource = ${resource})`;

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
export const createKey = Effect.fn("connections.createKey")(function* (
  person: Account,
  allowed: Allowed & { name: string },
) {
  const scopes = yield* checked(person, allowed);
  const name = yield* readName(allowed.name, "the key", 60);
  const key = yield* newToken(KEY_PREFIX);
  yield* guarded(
    [
      ...stillIn(person, allowed.organization),
      sql`INSERT INTO connections (id, person_id, project_id, organization_id, key_hash, name, scopes, created_at)
          VALUES (${yield* newId("con")}, ${person.id}, ${allowed.project.id}, ${allowed.organization},
                  ${yield* hashToken(key)}, ${name}, ${JSON.stringify(scopes)}, ${(yield* currentTime).toISOString()})`,
      ...(yield* noted(person, allowed, name)),
    ],
    left,
  );
  return key;
});

export const removeConnection = Effect.fn("connections.removeConnection")(function* (
  person: Account,
  id: string,
) {
  const row = yield* first<{
    client_id: string | null;
    organization_id: string | null;
    name: string;
    project: string;
    resource: string | null;
  }>(
    sql`SELECT c.client_id, c.organization_id, c.name, p.name AS project, p.resource
        FROM connections c JOIN projects p ON p.id = c.project_id
        WHERE c.id = ${id} AND c.person_id = ${person.id}`,
  );
  if (!row) return yield* refused("not_found", "That connection was already removed.");
  yield* guarded(
    [
      // Allowing the same app again puts another one in its place, which would stay.
      guard(sql`EXISTS (SELECT 1 FROM connections WHERE id = ${id})`),
      ...(row.client_id ? forget(person.id, row.client_id, row.resource ?? "") : []),
      mustWin(sql`DELETE FROM connections WHERE id = ${id}`),
      ...(row.organization_id
        ? [
            yield* logged(row.organization_id, person.id, "agent.removed", {
              agent: row.name,
              project: row.project,
            }),
          ]
        : []),
    ],
    () => refused("conflict", "This connection just changed. Reload the page and try again."),
  );
});

/** The other projects, and what this person lets `from` do in each. */
export const reachableFor = Effect.fn("connections.reachableFor")(function* (
  from: Project,
  person: string,
) {
  const [everything, allowed] = yield* Effect.all(
    [
      projects(),
      all<{ project_id: string; organization_id: string | null; scopes: string }>(
        sql`SELECT project_id, organization_id, scopes FROM connections
          WHERE person_id = ${person} AND client_id = ${from.id}`,
      ),
    ],
    { concurrency: 8 },
  );
  return everything.flatMap(({ id, name, resource, scopes }) => {
    if (!resource || id === from.id) return [];
    const row = allowed.find(({ project_id }) => project_id === id);
    return {
      ...{ name, resource, scopes },
      allowed: row
        ? {
            organization: row.organization_id,
            scopes: scopes.filter((scope) => storedTexts(row.scopes).includes(scope)),
          }
        : null,
    };
  });
});

const PASS_MINUTES = 10;

/**
 * Lets one project work in another as an agent of a person who allowed it. It is an access token like
 * that of any other agent, so removing the connection ends it at once.
 */
export const passFor = Effect.fn("connections.passFor")(function* (
  from: Project,
  { person, resource }: { person: string; resource: string },
) {
  const token = yield* newToken("pass");
  // Tokens go by the real clock, as those of better-auth do.
  const now = yield* realTime;
  const expiresAt = isoAfter(now, PASS_MINUTES * 60_000);
  const [, made] = yield* batch([
    sql`DELETE FROM auth_oauth_access_token
        WHERE user_id = ${person} AND client_id = ${from.id} AND expires_at < ${now.toISOString()}`,
    sql`INSERT INTO auth_oauth_access_token
          (id, token, client_id, user_id, resources, scopes, created_at, expires_at)
        SELECT ${yield* newId("tok")}, ${yield* hashToken(token)}, c.client_id, c.person_id,
               ${JSON.stringify([resource])}, c.scopes, ${now.toISOString()}, ${expiresAt}
        FROM connections c JOIN projects p ON p.id = c.project_id
        WHERE c.person_id = ${person} AND c.client_id = ${from.id} AND p.resource = ${resource}`,
  ]);
  if (!made?.changes)
    return yield* refused("forbidden", "This person has not allowed that. Send them to allow it.");
  return { token, expiresAt };
});
