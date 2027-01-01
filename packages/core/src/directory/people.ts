/** Accounts: who exists, whose address is confirmed, passwords and links to set a new one. */

import { email } from "@agent-kit/product/effect/schema";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { Effect, Result, Schema } from "effect";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, mustWin, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, realTime } from "../host.ts";
import { networkOf } from "../network.ts";
import type { Statement } from "../ports.ts";
import { isoAfter } from "../times.ts";
import { hashToken, newId, newToken, withCrypto } from "../tokens.ts";
import { logged } from "./activity.ts";
import type { Account } from "./types.ts";

const MINUTE = 60 * 1000;
export const DAY = 24 * 60 * MINUTE;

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

const decodeEmail = Schema.decodeUnknownResult(email.check(Schema.isMaxCodePoints(254)));
export const readEmail = Effect.fn("people.readEmail")(function* (text: string) {
  const read = decodeEmail(text.trim().toLowerCase());
  if (Result.isFailure(read)) return yield* refused("invalid", "Enter a full email address.");
  return read.success;
});
export const readName = Effect.fn("people.readName")(function* (
  text: string,
  what: string,
  longest = 100,
) {
  const name = text.replace(/\p{C}/gu, "").trim();
  if (!name || name.length > longest)
    return yield* refused("invalid", `Give ${what} a name of 1 to ${longest} characters.`);
  return name;
});

const inMs = Effect.fnUntraced(function* (ms: number) {
  return isoAfter(yield* currentTime, ms);
});

export { inMs as after };

export const personById = Effect.fn("people.personById")(function* (id: string) {
  const row = yield* first<PersonRow>(sql`SELECT * FROM auth_user WHERE id = ${id}`);
  return row && toAccount(row);
});
/** Whose session this is. One question, so that nobody's session ends between it and the answer. */
export const personOfSession = Effect.fn("people.personOfSession")(function* (session: string) {
  const row = yield* first<PersonRow>(
    sql`SELECT p.* FROM auth_session s JOIN auth_user p ON p.id = s.user_id WHERE s.id = ${session}`,
  );
  return row && toAccount(row);
});
/**
 * Holds while nobody has signed this person out everywhere, taken the account back or removed it since
 * it was read. What a request stores for them would otherwise outlive all that.
 */
export const unchanged = ({ id, confirmed, signedOutAt }: Account) =>
  guard(sql`EXISTS (SELECT 1 FROM auth_user WHERE id = ${id} AND email_verified = ${confirmed ? 1 : 0}
                    AND COALESCE(signed_out_at, '') = ${signedOutAt ?? ""})`);

export const personByEmail = Effect.fn("people.personByEmail")(function* (email: string) {
  const row = yield* first<PersonRow>(sql`SELECT * FROM auth_user WHERE email = ${email}`);
  return row && toAccount(row);
});
export const everyPerson = Effect.fn("people.everyPerson")(function* () {
  const rows = yield* all<PersonRow>(
    sql`SELECT * FROM auth_user ORDER BY LOWER(name), id LIMIT 1000`,
  );
  return rows.map(toAccount);
});

/** Null when the address already has an account. */
const create = Effect.fnUntraced(function* (
  person: { email: string; name: string },
  confirmed: boolean,
) {
  const at = (yield* currentTime).toISOString();
  const row = yield* first<{ id: string }>(
    sql`INSERT INTO auth_user (id, name, email, email_verified, created_at, updated_at)
        VALUES (${yield* newId("usr")}, ${person.name}, ${person.email}, ${confirmed ? 1 : 0}, ${at}, ${at})
        ON CONFLICT (email) DO NOTHING RETURNING id`,
  );
  return row?.id ?? null;
});

/**
 * Ends everything that lets someone act as this person: here, and through `signed_out_at` in every
 * project. better-auth compares its rows with the real clock, so its tables need no time of ours.
 */
const endSessions = Effect.fnUntraced(function* (id: string) {
  return [
    ...["session", "oauth_access_token", "oauth_refresh_token", "oauth_consent"].map((name) => ({
      sql: `DELETE FROM auth_${name} WHERE user_id = ?`,
      params: [id],
    })),
    sql`DELETE FROM sign_in_links WHERE person_id = ${id}`,
    mustWin(
      sql`UPDATE auth_user SET signed_out_at = ${(yield* currentTime).toISOString()} WHERE id = ${id}`,
    ),
  ];
});
const endConnections = (id: string) => sql`DELETE FROM connections WHERE person_id = ${id}`;

const signOut = Effect.fnUntraced(function* (id: string) {
  return [
    sql`DELETE FROM auth_session WHERE user_id = ${id}`,
    sql`DELETE FROM sign_in_links WHERE person_id = ${id}`,
    mustWin(
      sql`UPDATE auth_user SET signed_out_at = ${(yield* currentTime).toISOString()} WHERE id = ${id}`,
    ),
  ];
});
/** Signs out of this server and of every project. Agents stay connected. */
export const signOutEverywhere = Effect.fn("people.signOutEverywhere")(function* (id: string) {
  return yield* batch(yield* signOut(id));
});

/**
 * The account for an address that has just been confirmed. Somebody else may have claimed it first,
 * so every way to act as this person ends for them here. Whom they invited or let in stays.
 */
export const confirm = Effect.fn("people.confirm")(function* (person: {
  email: string;
  name: string;
}) {
  const created = yield* create(person, true);
  if (created) return created;
  const existing = yield* personByEmail(person.email);
  if (!existing) return yield* refused("conflict", "That account just changed. Try again.");
  if (!existing.confirmed) yield* takeBack(existing.id);
  return existing.id;
});
const takingBack = Effect.fnUntraced(function* (id: string) {
  return [
    sql`UPDATE auth_user SET email_verified = 1 WHERE id = ${id} AND email_verified = 0`,
    sql`DELETE FROM auth_account WHERE user_id = ${id}`,
    ...(yield* endSessions(id)),
    endConnections(id),
  ];
});
export const takeBack = Effect.fn("people.takeBack")(function* (id: string) {
  return yield* batch(yield* takingBack(id));
});

export const taken = () =>
  refused("conflict", "There is an account with this address. Sign in instead.");
/** For whoever opened an invitation on a server where people have passwords. */
export const createWithPassword = Effect.fn("people.createWithPassword")(function* (
  person: { email: string; name: string },
  password: string,
  confirmed: boolean,
) {
  const hash = yield* readPassword(password);
  const id = confirmed ? yield* confirm(person) : yield* create(person, false);
  if (!id) return yield* taken();
  // Its real owner may have taken it back since it was made.
  const still = confirmed
    ? []
    : [guard(sql`EXISTS (SELECT 1 FROM auth_user WHERE id = ${id} AND email_verified = 0)`)];
  yield* guarded([...still, ...(yield* storePassword(id, hash))], taken);
  return { id, hash };
});

const readPassword = Effect.fnUntraced(function* (password: string) {
  if (password.length < 10 || password.length > 200)
    return yield* refused("invalid", "Choose a password of 10 to 200 characters.");
  return yield* withCrypto(() => hashPassword(password));
});
const storePassword = Effect.fnUntraced(function* (id: string, hash: string) {
  const at = (yield* currentTime).toISOString();
  return [
    sql`DELETE FROM auth_account WHERE user_id = ${id} AND provider_id = 'credential'`,
    sql`INSERT INTO auth_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
        VALUES (${yield* newId("acc")}, ${id}, 'credential', ${id}, ${hash}, ${at}, ${at})`,
  ];
});

/** Checked when nobody has the address, so that an answer takes as long as for a wrong password. */
const NOBODY = `${"0".repeat(32)}:${"0".repeat(128)}`;
/** Returns the hash too: checking takes a while, and the account may be somebody else's after it. */
export const checkPassword = Effect.fn("people.checkPassword")(function* (
  email: string,
  password: string,
) {
  const row = yield* first<{ id: string; password: string }>(
    sql`SELECT p.id, a.password FROM auth_user p JOIN auth_account a ON a.user_id = p.id
        WHERE p.email = ${email.trim().toLowerCase()} AND a.provider_id = 'credential'`,
  );
  const matches = yield* withCrypto(() =>
    verifyPassword({
      hash: row?.password ?? NOBODY,
      password: password.slice(0, 200),
    }).catch(() => false),
  );
  return row && matches ? { id: row.id, hash: row.password } : null;
});
const hasPassword = (id: string, hash: string) =>
  sql`SELECT 1 AS found FROM auth_account
      WHERE user_id = ${id} AND provider_id = 'credential' AND password = ${hash}`;
export const isStillPassword = Effect.fn("people.isStillPassword")(function* ({
  id,
  hash,
}: {
  id: string;
  hash: string;
}) {
  return (yield* first(hasPassword(id, hash))) !== null;
});

/** Signs out everywhere too. */
export const changePassword = Effect.fn("people.changePassword")(function* (
  person: Account,
  current: string,
  next: string,
) {
  if (yield* tooMany("password", person.id, { each: 10, minutes: 15 }))
    return yield* refused("too_many", "Too many tries. Wait 15 minutes, then try again.");
  const wrong = () => refused("forbidden", "That is not your current password.");
  const checked = yield* checkPassword(person.email, current);
  if (checked?.id !== person.id) return yield* wrong();
  const hash = yield* readPassword(next);
  const { sql: found, params = [] } = hasPassword(person.id, checked.hash);
  yield* guarded(
    [
      guard({ sql: `EXISTS (${found})`, params }),
      ...(yield* storePassword(person.id, hash)),
      // Together: whoever had the old password must not stay when only half of it is saved.
      ...(yield* signOut(person.id)),
    ],
    wrong,
  );
});

/**
 * For someone who forgot their password. The operator makes it and passes it on, and so vouches that
 * the address is theirs.
 */
export const createSignInLink = Effect.fn("people.createSignInLink")(function* (
  by: Account,
  id: string,
) {
  if (!by.operator)
    return yield* refused("forbidden", "Only the operator of this server can do this.");
  if (!(yield* personById(id)))
    return yield* refused("not_found", "That person is no longer here. Reload the list.");
  return yield* storeSignInLink(id, 7 * DAY, [
    sql`DELETE FROM sign_in_links WHERE person_id = ${id}`,
  ]);
});
const storeSignInLink = Effect.fnUntraced(function* (
  id: string,
  lasts: number,
  replacing: Statement[] = [],
) {
  const token = yield* newToken("signin");
  yield* batch([
    ...replacing,
    sql`INSERT INTO sign_in_links (token_hash, person_id, expires_at)
        VALUES (${yield* hashToken(token)}, ${id}, ${yield* inMs(lasts)})`,
  ]);
  return token;
});
/**
 * For whoever says that an address is theirs, sent only to that address. Links from before go on
 * working, or a stranger could end them by asking. The operator has the owner key, and a mailbox must
 * not be another way to it.
 */
export const signInLinkFor = Effect.fn("people.signInLinkFor")(function* (email: string) {
  const person = yield* personByEmail(email);
  return person && !person.operator ? yield* storeSignInLink(person.id, 60 * MINUTE) : null;
});
export const personOfLink = Effect.fn("people.personOfLink")(function* (token: string) {
  const row = yield* first<PersonRow>(
    sql`SELECT p.* FROM sign_in_links l JOIN auth_user p ON p.id = l.person_id
        WHERE l.token_hash = ${yield* hashToken(token)} AND l.expires_at > ${(yield* currentTime).toISOString()}`,
  );
  return row && toAccount(row);
});
export const useSignInLink = Effect.fn("people.useSignInLink")(function* (
  token: string,
  password: string,
) {
  const hash = yield* readPassword(password);
  const person = yield* personOfLink(token);
  if (!person) return null;
  const { id, confirmed } = person;
  const unused = sql`EXISTS (SELECT 1 FROM sign_in_links WHERE token_hash = ${yield* hashToken(token)})`;
  return yield* guarded(
    [
      // Both ways end all links of this person, so the link is used up with the rest or not at all.
      guard(unused),
      ...(confirmed ? yield* signOut(id) : yield* takingBack(id)),
      ...(yield* storePassword(id, hash)),
    ],
    () => refused("not_found", "This link was used already."),
  ).pipe(
    Effect.as({ id, hash }),
    Effect.catchTag("AccessRefused", () => Effect.succeed(null)),
  );
});

/** Whoever holds the owner key. Makes the account the first time; ignores `person` after that. */
export const operatorId = Effect.fn("people.operatorId")(function* (person: {
  email: string;
  name: string;
}) {
  const find = () => first<{ id: string }>(sql`SELECT id FROM auth_user WHERE is_admin = 1`);
  const existing = yield* find();
  if (existing) return existing.id;
  const id = yield* confirm({
    email: yield* readEmail(person.email),
    name: yield* readName(person.name, "yourself"),
  });
  yield* batch([
    sql`UPDATE auth_user SET is_admin = 1
        WHERE id = ${id} AND NOT EXISTS (SELECT 1 FROM auth_user WHERE is_admin = 1)`,
  ]);
  return (yield* find())?.id ?? id;
});
export const operatorOf = Effect.fn("people.operatorOf")(function* () {
  const row = yield* first<PersonRow>(sql`SELECT * FROM auth_user WHERE is_admin = 1`);
  return row && toAccount(row);
});
export const hasOperator = Effect.fn("people.hasOperator")(function* () {
  return (yield* operatorOf()) !== null;
});

/** Off this server, out of every organization. What they used stays in the books. */
export const removePerson = Effect.fn("people.removePerson")(function* (by: Account, id: string) {
  if (!by.operator)
    return yield* refused("forbidden", "Only the operator of this server can do this.");
  const person = yield* personById(id);
  if (!person || person.operator)
    return yield* refused("not_found", "That person is no longer here. Reload the list.");

  const memberships = yield* all<{ organization_id: string }>(
    sql`SELECT organization_id FROM memberships WHERE person_id = ${id}`,
  );
  const at = (yield* currentTime).toISOString();
  yield* guarded(
    [
      guard(sql`EXISTS (SELECT 1 FROM auth_user WHERE id = ${id} AND is_admin = 0)`),
      ...(yield* Effect.forEach(
        memberships,
        (m) => logged(m.organization_id, by.id, "member.removed", { name: person.name }),
        { concurrency: 1 },
      )),
      // An organization always has an admin. If this is the only one, the operator steps in. Counted
      // here and not before, because another admin may be leaving in the same moment.
      sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
          SELECT m.organization_id, ${by.id}, 'admin', ${at} FROM memberships m
          WHERE m.person_id = ${id} AND NOT EXISTS (SELECT 1 FROM memberships o
            WHERE o.organization_id = m.organization_id AND o.role = 'admin' AND o.person_id <> ${id})
          ON CONFLICT (organization_id, person_id) DO UPDATE SET role = 'admin'`,
      ...(yield* endSessions(id)),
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
    () => refused("not_found", "That person is no longer here. Reload the list."),
  );
});

/** From one network, at signing in and at the owner key. */
export const GUESSES = { each: 20, minutes: 15 };

type Most = { each: number; minutes: number };
const bucketOf = Effect.fnUntraced(function* (
  what: string,
  who: Request | string,
  { minutes }: Most,
) {
  const window = Math.floor((yield* currentTime).getTime() / (minutes * MINUTE));
  return `${what}:${window}:${typeof who === "string" ? who : `from ${networkOf(who)}`}`;
});
/** Whether there were as many tries as are allowed, without counting one. */
export const usedUp = Effect.fn("people.usedUp")(function* (
  what: string,
  who: Request | string,
  most: Most,
) {
  const row = yield* first<{ count: number }>(
    sql`SELECT count FROM attempts WHERE bucket = ${yield* bucketOf(what, who, most)}`,
  );
  return (row?.count ?? 0) >= most.each;
});

/**
 * Counts a try and says whether it was one too many. There is no limit for the whole server, because
 * a stranger could use it up and shut everybody out.
 */
export const tooMany = Effect.fn("people.tooMany")(function* (
  what: string,
  who: Request | string,
  most: Most,
) {
  const row = yield* first<{ count: number }>(
    sql`INSERT INTO attempts (bucket, count, expires_at)
        VALUES (${yield* bucketOf(what, who, most)}, 1, ${yield* inMs(most.minutes * MINUTE)})
        ON CONFLICT (bucket) DO UPDATE SET count = attempts.count + 1 RETURNING count`,
  );
  return (row?.count ?? 0) > most.each;
});

/** Rows nobody can use any more. better-auth's tables go by the real clock, ours by the port's. */
export const expiredRows = Effect.fn("people.expiredRows")(function* () {
  const real = yield* realTime;
  const ours = yield* currentTime;
  const theirs = ["session", "verification", "oauth_access_token", "oauth_refresh_token"];
  return [
    ...[...theirs, "oauth_client_assertion"].map((name) => ({
      sql: `DELETE FROM auth_${name} WHERE expires_at < ?`,
      params: [real.toISOString()],
    })),
    ...["sign_in_links", "attempts"].map((name) => ({
      sql: `DELETE FROM ${name} WHERE expires_at < ?`,
      params: [ours.toISOString()],
    })),
    // Anyone may register a client, so those that nobody allows do not stay.
    sql`DELETE FROM auth_oauth_client WHERE updated_at < ${isoAfter(real, -DAY)}
        AND client_id NOT IN (SELECT id FROM projects)
        AND client_id NOT IN (SELECT client_id FROM connections WHERE client_id IS NOT NULL)`,
    // Work whose server died long ago. Until then `settle` still finds it.
    sql`DELETE FROM usage WHERE reserved_until < ${isoAfter(ours, -7 * DAY)}`,
  ];
});
