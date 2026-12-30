/** Accounts: who exists, whose address is confirmed, passwords and links to set a new one. */
import { AccessError, type Person } from "@agent-access/client";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { z } from "zod";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { hashToken, newId, newToken } from "../ids.ts";
import { networkOf } from "../network.ts";
import type { Context, Statement } from "../ports.ts";
import { logged } from "./activity.ts";

const MINUTE = 60 * 1000;
export const DAY = 24 * 60 * MINUTE;

/** Someone using the portal. */
export interface Account extends Person {
  /** Runs this server. */
  operator: boolean;
  signedOutAt: string | null;
}

interface PersonRow {
  id: string;
  name: string;
  email: string;
  email_verified: number;
  is_admin: number;
  signed_out_at: string | null;
}
const toAccount = (row: PersonRow): Account => ({
  id: row.id,
  name: row.name,
  email: row.email,
  confirmed: row.email_verified === 1,
  operator: row.is_admin === 1,
  signedOutAt: row.signed_out_at,
});

const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());
export function readEmail(text: string): string {
  const result = Email.safeParse(text);
  if (!result.success) throw new AccessError("invalid", "Enter a full email address.");
  return result.data;
}
export function readName(text: string, what: string, longest = 100): string {
  const name = text.replace(/\p{C}/gu, "").trim();
  if (!name || name.length > longest)
    throw new AccessError("invalid", `Give ${what} a name of 1 to ${longest} characters.`);
  return name;
}

const inMs = ({ ports }: Context, ms: number) => new Date(ports.now().getTime() + ms).toISOString();

export { inMs as after };

export async function personById({ ports }: Context, id: string): Promise<Account | null> {
  const row = await first<PersonRow>(ports.db, sql`SELECT * FROM auth_user WHERE id = ${id}`);
  return row && toAccount(row);
}
export async function personByEmail({ ports }: Context, email: string): Promise<Account | null> {
  const row = await first<PersonRow>(ports.db, sql`SELECT * FROM auth_user WHERE email = ${email}`);
  return row && toAccount(row);
}
export async function everyPerson({ ports }: Context): Promise<Account[]> {
  const rows = await all<PersonRow>(
    ports.db,
    sql`SELECT * FROM auth_user ORDER BY LOWER(name), id LIMIT 1000`,
  );
  return rows.map(toAccount);
}

/** Null when the address already has an account. */
async function create(ctx: Context, person: { email: string; name: string }, confirmed: boolean) {
  const at = ctx.ports.now().toISOString();
  const row = await first<{ id: string }>(
    ctx.ports.db,
    sql`INSERT INTO auth_user (id, name, email, email_verified, created_at, updated_at)
        VALUES (${newId("usr")}, ${person.name}, ${person.email}, ${confirmed ? 1 : 0}, ${at}, ${at})
        ON CONFLICT (email) DO NOTHING RETURNING id`,
  );
  return row?.id ?? null;
}

/**
 * Ends everything that lets someone act as this person: here, and through `signed_out_at` in every
 * project. better-auth compares its rows with the real clock, so its tables need no time of ours.
 */
const endSessions = (ctx: Context, id: string): Statement[] => [
  ...["session", "oauth_access_token", "oauth_refresh_token", "oauth_consent"].map((name) => ({
    sql: `DELETE FROM auth_${name} WHERE user_id = ?`,
    params: [id],
  })),
  sql`DELETE FROM sign_in_links WHERE person_id = ${id}`,
  sql`UPDATE auth_user SET signed_out_at = ${ctx.ports.now().toISOString()} WHERE id = ${id}`,
];
const endConnections = (id: string) => sql`DELETE FROM connections WHERE person_id = ${id}`;

const signOut = (ctx: Context, id: string): Statement[] => [
  sql`DELETE FROM auth_session WHERE user_id = ${id}`,
  sql`DELETE FROM sign_in_links WHERE person_id = ${id}`,
  sql`UPDATE auth_user SET signed_out_at = ${ctx.ports.now().toISOString()} WHERE id = ${id}`,
];
/** Signs out of this server and of every project. Agents stay connected. */
export const signOutEverywhere = (ctx: Context, id: string) => ctx.ports.db.batch(signOut(ctx, id));

/**
 * The account for an address that has just been confirmed. Somebody else may have claimed it first,
 * so all access that account gave them ends here.
 */
export async function confirm(ctx: Context, person: { email: string; name: string }) {
  const created = await create(ctx, person, true);
  if (created) return created;
  const existing = await personByEmail(ctx, person.email);
  if (!existing) throw new AccessError("conflict", "That account just changed. Try again.");
  if (!existing.confirmed) await takeBack(ctx, existing.id);
  return existing.id;
}
const takingBack = (ctx: Context, id: string): Statement[] => [
  sql`UPDATE auth_user SET email_verified = 1 WHERE id = ${id} AND email_verified = 0`,
  sql`DELETE FROM auth_account WHERE user_id = ${id}`,
  ...endSessions(ctx, id),
  endConnections(id),
];
export const takeBack = (ctx: Context, id: string) => ctx.ports.db.batch(takingBack(ctx, id));

/** For whoever opened an invitation on a server where people have passwords. */
export async function createWithPassword(
  ctx: Context,
  person: { email: string; name: string },
  password: string,
  confirmed: boolean,
): Promise<string> {
  const hash = await readPassword(password);
  const id = confirmed ? await confirm(ctx, person) : await create(ctx, person, false);
  const taken = () =>
    new AccessError("conflict", "There is an account with this address. Sign in instead.");
  if (!id) throw taken();
  // Its real owner may have taken it back since it was made.
  const still = confirmed
    ? []
    : [guard(sql`EXISTS (SELECT 1 FROM auth_user WHERE id = ${id} AND email_verified = 0)`)];
  await guarded(ctx.ports.db, [...still, ...storePassword(ctx, id, hash)], taken);
  return id;
}

async function readPassword(password: string): Promise<string> {
  if (password.length < 10 || password.length > 200)
    throw new AccessError("invalid", "Choose a password of 10 to 200 characters.");
  return hashPassword(password);
}
const storePassword = (ctx: Context, id: string, hash: string): Statement[] => {
  const at = ctx.ports.now().toISOString();
  return [
    sql`DELETE FROM auth_account WHERE user_id = ${id} AND provider_id = 'credential'`,
    sql`INSERT INTO auth_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
        VALUES (${newId("acc")}, ${id}, 'credential', ${id}, ${hash}, ${at}, ${at})`,
  ];
};

/** Checked when nobody has the address, so that an answer takes as long as for a wrong password. */
const NOBODY = `${"0".repeat(32)}:${"0".repeat(128)}`;
/** Returns the hash too: checking takes a while, and the account may be somebody else's after it. */
export async function checkPassword(ctx: Context, email: string, password: string) {
  const row = await first<{ id: string; password: string }>(
    ctx.ports.db,
    sql`SELECT p.id, a.password FROM auth_user p JOIN auth_account a ON a.user_id = p.id
        WHERE p.email = ${email.trim().toLowerCase()} AND a.provider_id = 'credential'`,
  );
  const matches = await verifyPassword({
    hash: row?.password ?? NOBODY,
    password: password.slice(0, 200),
  }).catch(() => false);
  return row && matches ? { id: row.id, hash: row.password } : null;
}
const hasPassword = (id: string, hash: string) =>
  sql`SELECT 1 AS found FROM auth_account
      WHERE user_id = ${id} AND provider_id = 'credential' AND password = ${hash}`;
export const isStillPassword = async (
  { ports }: Context,
  { id, hash }: { id: string; hash: string },
) => (await first(ports.db, hasPassword(id, hash))) !== null;

export async function changePassword(ctx: Context, person: Account, current: string, next: string) {
  if (await tooMany(ctx, "password", person.id, { each: 10, minutes: 15 }))
    throw new AccessError("too_many", "Too many tries. Wait 15 minutes, then try again.");
  const wrong = () => new AccessError("forbidden", "That is not your current password.");
  const checked = await checkPassword(ctx, person.email, current);
  if (checked?.id !== person.id) throw wrong();
  const hash = await readPassword(next);
  const { sql: found, params = [] } = hasPassword(person.id, checked.hash);
  await guarded(
    ctx.ports.db,
    [guard({ sql: `EXISTS (${found})`, params }), ...storePassword(ctx, person.id, hash)],
    wrong,
  );
}

/**
 * For someone who forgot their password. The operator makes it and passes it on, and so vouches that
 * the address is theirs.
 */
export async function createSignInLink(ctx: Context, by: Account, id: string): Promise<string> {
  if (!by.operator)
    throw new AccessError("forbidden", "Only the operator of this server can do this.");
  if (!(await personById(ctx, id)))
    throw new AccessError("not_found", "That person is no longer here. Reload the list.");
  return storeSignInLink(ctx, id, 7 * DAY, [
    sql`DELETE FROM sign_in_links WHERE person_id = ${id}`,
  ]);
}
async function storeSignInLink(
  ctx: Context,
  id: string,
  lasts: number,
  replacing: Statement[] = [],
): Promise<string> {
  const token = newToken("signin");
  await ctx.ports.db.batch([
    ...replacing,
    sql`INSERT INTO sign_in_links (token_hash, person_id, expires_at)
        VALUES (${await hashToken(token)}, ${id}, ${inMs(ctx, lasts)})`,
  ]);
  return token;
}
/**
 * For whoever says that an address is theirs, sent only to that address. Links from before go on
 * working, or a stranger could end them by asking. The operator has the owner key, and a mailbox must
 * not be another way to it.
 */
export async function signInLinkFor(ctx: Context, email: string): Promise<string | null> {
  const person = await personByEmail(ctx, email);
  return person && !person.operator ? storeSignInLink(ctx, person.id, 60 * MINUTE) : null;
}
export async function personOfLink(ctx: Context, token: string): Promise<Account | null> {
  const row = await first<PersonRow>(
    ctx.ports.db,
    sql`SELECT p.* FROM sign_in_links l JOIN auth_user p ON p.id = l.person_id
        WHERE l.token_hash = ${await hashToken(token)} AND l.expires_at > ${ctx.ports.now().toISOString()}`,
  );
  return row && toAccount(row);
}
export async function useSignInLink(ctx: Context, token: string, password: string) {
  const hash = await readPassword(password);
  const used = await first<{ person_id: string }>(
    ctx.ports.db,
    sql`DELETE FROM sign_in_links WHERE token_hash = ${await hashToken(token)}
        AND expires_at > ${ctx.ports.now().toISOString()} RETURNING person_id`,
  );
  if (!used) return null;
  const id = used.person_id;
  const confirmed = (await personById(ctx, id))?.confirmed;
  await ctx.ports.db.batch([
    ...(confirmed ? signOut(ctx, id) : takingBack(ctx, id)),
    ...storePassword(ctx, id, hash),
  ]);
  return id;
}

/** Whoever holds the owner key. Makes the account the first time; ignores `person` after that. */
export async function operatorId(ctx: Context, person: { email: string; name: string }) {
  const find = () =>
    first<{ id: string }>(ctx.ports.db, sql`SELECT id FROM auth_user WHERE is_admin = 1`);
  const existing = await find();
  if (existing) return existing.id;
  const id = await confirm(ctx, {
    email: readEmail(person.email),
    name: readName(person.name, "yourself"),
  });
  await ctx.ports.db.batch([
    sql`UPDATE auth_user SET is_admin = 1
        WHERE id = ${id} AND NOT EXISTS (SELECT 1 FROM auth_user WHERE is_admin = 1)`,
  ]);
  return (await find())?.id ?? id;
}
export async function operatorOf({ ports }: Context): Promise<Account | null> {
  const row = await first<PersonRow>(ports.db, sql`SELECT * FROM auth_user WHERE is_admin = 1`);
  return row && toAccount(row);
}
export const hasOperator = async (ctx: Context) => (await operatorOf(ctx)) !== null;

/** Off this server, out of every organization. What they used stays in the books. */
export async function removePerson(ctx: Context, by: Account, id: string): Promise<void> {
  if (!by.operator)
    throw new AccessError("forbidden", "Only the operator of this server can do this.");
  const person = await personById(ctx, id);
  if (!person || person.operator)
    throw new AccessError("not_found", "That person is no longer here. Reload the list.");
  const { db } = ctx.ports;
  const memberships = await all<{ organization_id: string; others: number }>(
    db,
    sql`SELECT m.organization_id, (SELECT COUNT(*) FROM memberships o
          WHERE o.organization_id = m.organization_id AND o.role = 'admin' AND o.person_id <> ${id}) AS others
        FROM memberships m WHERE m.person_id = ${id}`,
  );
  await guarded(
    db,
    [
      guard(sql`EXISTS (SELECT 1 FROM auth_user WHERE id = ${id} AND is_admin = 0)`),
      ...memberships.map((m) =>
        logged(ctx, m.organization_id, by.id, "member.removed", { name: person.name }),
      ),
      // An organization always has an admin. If this was the only one, the operator steps in.
      ...memberships
        .filter((m) => m.others === 0)
        .map(
          (m) =>
            sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
                VALUES (${m.organization_id}, ${by.id}, 'admin', ${ctx.ports.now().toISOString()})
                ON CONFLICT (organization_id, person_id) DO UPDATE SET role = 'admin'`,
        ),
      ...endSessions(ctx, id),
      endConnections(id),
      sql`DELETE FROM product_permits WHERE principal IN (
            SELECT 'member:' || organization_id || ':' || person_id FROM memberships WHERE person_id = ${id})`,
      sql`DELETE FROM memberships WHERE person_id = ${id}`,
      sql`DELETE FROM group_members WHERE person_id = ${id}`,
      sql`DELETE FROM invitations WHERE accepted_by = ${id} OR email = ${person.email}`,
      sql`INSERT INTO removed_accounts (provider_id, account_id)
          SELECT provider_id, account_id FROM auth_account
          WHERE user_id = ${id} AND provider_id <> 'credential' ON CONFLICT DO NOTHING`,
      sql`DELETE FROM auth_account WHERE user_id = ${id}`,
      sql`DELETE FROM auth_user WHERE id = ${id}`,
    ],
    () => new AccessError("not_found", "That person is no longer here. Reload the list."),
  );
}

/** From one network, at signing in and at the owner key. */
export const GUESSES = { each: 20, minutes: 15 };

type Most = { each: number; minutes: number };
function bucketOf({ ports }: Context, what: string, who: Request | string, { minutes }: Most) {
  const window = Math.floor(ports.now().getTime() / (minutes * MINUTE));
  return `${what}:${window}:${typeof who === "string" ? who : `from ${networkOf(who)}`}`;
}
/** Whether there were as many tries as are allowed, without counting one. */
export async function usedUp(ctx: Context, what: string, who: Request | string, most: Most) {
  const row = await first<{ count: number }>(
    ctx.ports.db,
    sql`SELECT count FROM attempts WHERE bucket = ${bucketOf(ctx, what, who, most)}`,
  );
  return (row?.count ?? 0) >= most.each;
}

/**
 * Counts a try and says whether it was one too many. There is no limit for the whole server, because
 * a stranger could use it up and shut everybody out.
 */
export async function tooMany(
  ctx: Context,
  what: string,
  who: Request | string,
  most: Most,
): Promise<boolean> {
  const row = await first<{ count: number }>(
    ctx.ports.db,
    sql`INSERT INTO attempts (bucket, count, expires_at)
        VALUES (${bucketOf(ctx, what, who, most)}, 1, ${inMs(ctx, most.minutes * MINUTE)})
        ON CONFLICT (bucket) DO UPDATE SET count = attempts.count + 1 RETURNING count`,
  );
  return (row?.count ?? 0) > most.each;
}

/** Rows nobody can use any more. better-auth's tables go by the real clock, ours by the port's. */
export function expiredRows({ ports }: Context): Statement[] {
  const real = new Date();
  const theirs = ["session", "verification", "oauth_access_token", "oauth_refresh_token"];
  return [
    ...[...theirs, "oauth_client_assertion"].map((name) => ({
      sql: `DELETE FROM auth_${name} WHERE expires_at < ?`,
      params: [real.toISOString()],
    })),
    ...["sign_in_links", "attempts"].map((name) => ({
      sql: `DELETE FROM ${name} WHERE expires_at < ?`,
      params: [ports.now().toISOString()],
    })),
    // Anyone may register a client, so those that nobody allows do not stay.
    sql`DELETE FROM auth_oauth_client WHERE updated_at < ${new Date(real.getTime() - DAY).toISOString()}
        AND client_id NOT IN (SELECT id FROM projects)
        AND client_id NOT IN (SELECT client_id FROM connections WHERE client_id IS NOT NULL)`,
    // Work whose server died long ago. Until then `settle` still finds it.
    sql`DELETE FROM usage WHERE reserved_until < ${new Date(ports.now().getTime() - 7 * DAY).toISOString()}`,
  ];
}
