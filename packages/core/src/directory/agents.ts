/** Whom the token of an agent speaks for, in a project or through Kit. */

import type { AgentIdentity } from "@agent-access/client";
import { Effect } from "effect";
import { batch, first } from "../db/database.ts";
import { sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, Later, realTime } from "../host.ts";
import { storedTexts } from "../stored.ts";
import { hashToken, newToken } from "../tokens.ts";
import { identityOf } from "./identity.ts";
import { permittedProducts } from "./products.ts";
import { gatewayOf } from "./projects.ts";
import { isChosen } from "./rules.ts";
import type { Project } from "./types.ts";

export const KEY_PREFIX = "aak";
const PASS_PREFIX = "kit";
const PASS_SECONDS = 60;

interface Found {
  id: string;
  person_id: string;
  organization_id: string | null;
  name: string;
  allowed: string;
  /** What the token itself was issued for, which can be less. */
  asked: string;
  targets: string;
  last_used_at: string | null;
}
/**
 * Whom a token speaks for, if it was given out for this project. Joined to the connection, so it is
 * worth nothing once that is gone and can do no more than the person's latest answer.
 */
export const agentOf = Effect.fn("agents.agentOf")(function* (project: Project, token: string) {
  const hash = yield* hashToken(token);
  if (token.startsWith(`${PASS_PREFIX}_`)) return yield* passedAgent(project, hash);
  const connected = yield* connectedAgent(project, hash, token.startsWith(`${KEY_PREFIX}_`));
  return connected?.identity ?? null;
});

const connectedAgent = Effect.fnUntraced(function* (project: Project, hash: string, key: boolean) {
  const row = key
    ? yield* first<Found>(
        sql`SELECT id, person_id, organization_id, name, scopes AS allowed, scopes AS asked,
                   kit_targets AS targets, last_used_at
            FROM connections WHERE key_hash = ${hash} AND project_id = ${project.id}`,
      )
    : yield* first<Found>(
        sql`SELECT c.id, c.person_id, c.organization_id, c.name, c.scopes AS allowed, t.scopes AS asked,
                   c.kit_targets AS targets, c.last_used_at
            FROM auth_oauth_access_token t
            JOIN connections c ON c.client_id = t.client_id AND c.person_id = t.user_id
            WHERE t.token = ${hash} AND c.project_id = ${project.id}
              AND t.resources = ${JSON.stringify([project.resource])}
              AND t.revoked IS NULL AND t.expires_at > ${(yield* realTime).toISOString()}
              AND t.confirmation IS NULL`, // bound to a key the caller would have to prove
      );
  if (!row) return null;
  const identity = yield* identityOf(row.person_id, { organization: row.organization_id });
  // They left the organization the agent worked for.
  if (!identity || (row.organization_id && !identity.organizations.length)) return null;
  yield* touch(row);
  const [allowed, asked, targets] = [row.allowed, row.asked, row.targets].map(storedTexts);
  return {
    /** The products somebody chose for it. Empty for anything but Kit. */
    targets: targets ?? [],
    identity: {
      ...identity,
      agent: { id: row.id, name: row.name },
      // A project can offer less than when the person allowed it.
      scopes: project.scopes.filter((scope) => allowed?.includes(scope) && asked?.includes(scope)),
      organization: row.organization_id,
    } satisfies AgentIdentity,
  };
});

const touch = Effect.fnUntraced(function* ({ id, last_used_at }: Found) {
  const minuteAgo = new Date((yield* currentTime).getTime() - 60_000).toISOString();
  if (last_used_at && last_used_at > minuteAgo) return;
  const at = (yield* currentTime).toISOString();
  yield* (yield* Later).after(
    batch([sql`UPDATE connections SET last_used_at = ${at} WHERE id = ${id}`]),
  );
});

/** What a connection to Kit may use right now: chosen by the person, and permitted to them. */
const usable = Effect.fnUntraced(function* (gateway: Project, sourceHash: string) {
  const connected = yield* connectedAgent(gateway, sourceHash, false);
  const organization = connected?.identity.organization;
  if (!connected || !organization) return null;
  const { identity, targets } = connected;
  const permitted = yield* permittedProducts(organization, identity.principals);
  const products = permitted.flatMap((product) => {
    const scopes = product.scopes.filter((scope) => identity.scopes.includes(scope));
    return isChosen(targets, product) && scopes.includes("read") ? [{ ...product, scopes }] : [];
  });
  return { identity, products };
});

/** Passes for the products that a connection may use. Each is good for one of them, for a minute. */
export const productsFor = Effect.fn("agents.productsFor")(function* (
  gateway: Project,
  { token, handle }: { token: string; handle?: string | undefined },
) {
  if (gateway.kind !== "gateway")
    return yield* refused("forbidden", "Only Agent Kit can work in other products like this.");
  const source = yield* hashToken(token);
  const found = yield* usable(gateway, source);
  if (!found) return [];
  // Passes go by the real clock, as the tokens of better-auth do.
  const now = (yield* realTime).getTime();
  const expiresAt = new Date(now + PASS_SECONDS * 1000).toISOString();
  const made = yield* Effect.all(
    found.products
      .filter((product) => handle === undefined || product.handle === handle)
      .map(
        Effect.fnUntraced(function* (product) {
          const pass = yield* newToken(PASS_PREFIX);
          return { product, pass, hash: yield* hashToken(pass) };
        }),
      ),
    { concurrency: 8 },
  );
  yield* batch([
    sql`DELETE FROM kit_passes WHERE expires_at <= ${new Date(now).toISOString()}`,
    ...made.map(
      ({ product, hash }) =>
        sql`INSERT INTO kit_passes (token_hash, source_hash, connection_id, target_id, scopes, expires_at)
            VALUES (${hash}, ${source}, ${found.identity.agent.id}, ${product.id},
                    ${JSON.stringify(product.scopes)}, ${expiresAt})`,
    ),
  ]);
  return made.map(({ product: { handle, name, resource, personal, scopes }, pass }) => ({
    ...{ handle, name, resource, personal, scopes },
    pass: { token: pass, expiresAt },
  }));
});

/** Everything is looked at again, so that what was taken away meanwhile is gone at once. */
const passedAgent = Effect.fnUntraced(function* (target: Project, hash: string) {
  const pass = yield* first<{ source_hash: string; connection_id: string; scopes: string }>(
    sql`SELECT source_hash, connection_id, scopes FROM kit_passes WHERE token_hash = ${hash}
        AND target_id = ${target.id} AND expires_at > ${(yield* realTime).toISOString()}`,
  );
  const gateway = pass && (yield* gatewayOf());
  const found = gateway && (yield* usable(gateway, pass.source_hash));
  const product = found?.products.find(({ id }) => id === target.id);
  if (!found || !product || found.identity.agent.id !== pass?.connection_id) return null;
  const issued = storedTexts(pass.scopes);
  return {
    ...found.identity,
    scopes: product.scopes.filter((scope) => issued.includes(scope)),
    kit: { personal: product.personal },
  } satisfies AgentIdentity;
});
