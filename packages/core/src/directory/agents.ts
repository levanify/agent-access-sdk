/** Whom the token of an agent speaks for, in a project or through Kit. */
import { AccessError, type AgentIdentity, type KitProduct, type Scope } from "@agent-access/client";
import { first, sql } from "../db/sql.ts";
import { hashToken, newToken } from "../ids.ts";
import type { Context } from "../ports.ts";
import { identityOf } from "./identity.ts";
import { isChosen, permittedProducts } from "./products.ts";
import { gatewayOf, type Project } from "./projects.ts";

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
interface Connected {
  identity: AgentIdentity;
  /** The products somebody chose for it. Empty for anything but Kit. */
  targets: string[];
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
  if (token.startsWith(`${PASS_PREFIX}_`)) return passedAgent(ctx, project, hash);
  const connected = await connectedAgent(ctx, project, hash, token.startsWith(`${KEY_PREFIX}_`));
  return connected?.identity ?? null;
}

async function connectedAgent(
  ctx: Context,
  project: Project,
  hash: string,
  key: boolean,
): Promise<Connected | null> {
  const { db } = ctx.ports;
  const row = key
    ? await first<Found>(
        db,
        sql`SELECT id, person_id, organization_id, name, scopes AS allowed, scopes AS asked,
                   kit_targets AS targets, last_used_at
            FROM connections WHERE key_hash = ${hash} AND project_id = ${project.id}`,
      )
    : await first<Found>(
        db,
        sql`SELECT c.id, c.person_id, c.organization_id, c.name, c.scopes AS allowed, t.scopes AS asked,
                   c.kit_targets AS targets, c.last_used_at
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
  const [allowed, asked, targets] = [row.allowed, row.asked, row.targets].map(
    (text) => JSON.parse(text) as string[],
  );
  return {
    targets: targets ?? [],
    identity: {
      ...identity,
      agent: { id: row.id, name: row.name },
      // A project can offer less than when the person allowed it.
      scopes: project.scopes.filter((scope) => allowed?.includes(scope) && asked?.includes(scope)),
      organization: row.organization_id,
    },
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

/** What a connection to Kit may use right now: chosen by the person, and permitted to them. */
async function usable(ctx: Context, gateway: Project, sourceHash: string) {
  const connected = await connectedAgent(ctx, gateway, sourceHash, false);
  const organization = connected?.identity.organization;
  if (!connected || !organization) return null;
  const { identity, targets } = connected;
  const permitted = await permittedProducts(ctx, organization, identity.principals);
  const products = permitted.flatMap((product) => {
    const scopes = product.scopes.filter((scope) => identity.scopes.includes(scope));
    return isChosen(targets, product) && scopes.includes("read") ? [{ ...product, scopes }] : [];
  });
  return { identity, products };
}

/** Passes for the products that a connection may use. Each is good for one of them, for a minute. */
export async function productsFor(
  ctx: Context,
  gateway: Project,
  { token, handle }: { token: string; handle?: string | undefined },
): Promise<KitProduct[]> {
  if (gateway.kind !== "gateway")
    throw new AccessError("forbidden", "Only Agent Kit can work in other products like this.");
  const source = await hashToken(token);
  const found = await usable(ctx, gateway, source);
  if (!found) return [];
  // Passes go by the real clock, as the tokens of better-auth do.
  const now = Date.now();
  const expiresAt = new Date(now + PASS_SECONDS * 1000).toISOString();
  const made = await Promise.all(
    found.products
      .filter((product) => handle === undefined || product.handle === handle)
      .map(async (product) => {
        const pass = newToken(PASS_PREFIX);
        return { product, pass, hash: await hashToken(pass) };
      }),
  );
  await ctx.ports.db.batch([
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
}

/** Everything is looked at again, so that what was taken away meanwhile is gone at once. */
async function passedAgent(
  ctx: Context,
  target: Project,
  hash: string,
): Promise<AgentIdentity | null> {
  const pass = await first<{ source_hash: string; connection_id: string; scopes: string }>(
    ctx.ports.db,
    sql`SELECT source_hash, connection_id, scopes FROM kit_passes WHERE token_hash = ${hash}
        AND target_id = ${target.id} AND expires_at > ${new Date().toISOString()}`,
  );
  const gateway = pass && (await gatewayOf(ctx));
  const found = gateway && (await usable(ctx, gateway, pass.source_hash));
  const product = found?.products.find(({ id }) => id === target.id);
  if (!found || !product || found.identity.agent.id !== pass?.connection_id) return null;
  const issued = JSON.parse(pass.scopes) as Scope[];
  return {
    ...found.identity,
    scopes: product.scopes.filter((scope) => issued.includes(scope)),
    kit: { personal: product.personal },
  };
}
