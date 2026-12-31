/**
 * The books. `usage` is the only thing that takes from a balance and `credit_grants` the only thing
 * that adds to it. Amounts are whole thousandths of a credit.
 */

import type { Credits, UsageRequest } from "@agent-access/client";
import { Effect } from "effect";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, Settings } from "../host.ts";
import type { Statement } from "../ports.ts";
import { newId } from "../tokens.ts";
import { logged } from "./activity.ts";
import { fromStored, toStored } from "./organizations.ts";
import type { Account } from "./people.ts";
import type { Project } from "./projects.ts";

const MOST = 1e9;
export const monthStart = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth())).toISOString();

const balance = Effect.fnUntraced(function* (organization: string, person: string | null) {
  const now = yield* currentTime;
  const row = yield* first<{
    credits: number;
    unlimited: number;
    member_limit: number | null;
    reserved: number;
    spent: number;
  }>(
    sql`SELECT o.credits, o.unlimited, o.member_limit,
          (SELECT COALESCE(SUM(u.credits), 0) FROM usage u
            WHERE u.organization_id = o.id AND u.reserved_until > ${now.toISOString()}) AS reserved,
          (SELECT COALESCE(SUM(u.credits), 0) FROM usage u
            WHERE u.organization_id = o.id AND u.person_id = ${person} AND u.at >= ${monthStart(now)}
              AND (u.reserved_until IS NULL OR u.reserved_until > ${now.toISOString()})) AS spent
        FROM organizations o WHERE o.id = ${organization}`,
  );
  if (!row) return yield* refused("not_found", "There is no such organization.");
  const metered = (yield* Settings).credits && !row.unlimited;
  return {
    /** Null for no limit. */
    available: metered ? row.credits - row.reserved : null,
    /** What this person used since the start of the month, with what is reserved. 0 for nobody. */
    spent: row.spent,
    limit: person === null ? null : row.member_limit,
  };
});
const busy = () => refused("conflict", "Too much happened at once. Try again.");
const shown = (stored: number | null) => (stored === null ? null : fromStored(stored));

export const reserve = Effect.fn("credits.reserve")(function* (
  project: Project,
  request: UsageRequest & { minutes: number },
) {
  const { organization, person, reference, what, minutes } = request;
  const amount = yield* readAmount(request.credits);

  const now = yield* currentTime;
  const at = now.toISOString();
  const until = new Date(now.getTime() + minutes * 60_000).toISOString();

  /**
   * The same work again: nothing new is reserved while its credits are held. A reservation that ran
   * out or came to nothing holds none, so it is replaced by a new one.
   */
  const repeated = Effect.fnUntraced(function* () {
    const found = yield* first<{
      id: string;
      organization_id: string;
      person_id: string | null;
      credits: number;
      reserved_until: string | null;
    }>(
      sql`SELECT id, organization_id, person_id, credits, reserved_until FROM usage
          WHERE project_id = ${project.id} AND reference = ${reference}`,
    );
    if (!found) return null;
    if (found.organization_id !== organization || found.person_id !== person)
      return yield* refused("invalid", "This reference was used for someone else's work.");
    if (found.reserved_until === null && found.credits > 0)
      return yield* refused(
        "already_paid",
        "This work was done and paid. Use a new reference to do it again.",
      );
    if (found.reserved_until === null || found.reserved_until <= at) return null;
    const { available } = yield* balance(organization, person);
    return { id: found.id, available: shown(available) };
  });
  const again = yield* repeated();
  if (again) return again;

  // Reads and decides first, to say why not. The guards then decide again in the same transaction,
  // because other work may have been reserved in between.
  const refuse = Effect.fnUntraced(function* () {
    const { available, spent, limit } = yield* balance(organization, person);
    const member =
      person === null ||
      (yield* first(
        sql`SELECT 1 AS found FROM memberships
            WHERE organization_id = ${organization} AND person_id = ${person}`,
      ));
    if (!member)
      return refused("forbidden", "Only members of the organization can use its credits.");
    if (available !== null && available < amount)
      return refused(
        "no_credits",
        `This needs ${fromStored(amount)} credits, and your organization has ${fromStored(Math.max(0, available))} left. An admin can add more.`,
      );
    if (limit !== null && spent + amount > limit)
      return refused(
        "over_limit",
        `This needs ${fromStored(amount)} credits, and you have ${fromStored(Math.max(0, limit - spent))} left of your ${fromStored(limit)} this month. An admin can raise the limit.`,
      );
    return null;
  });

  const id = yield* newId("use");
  const metered: Statement[] = (yield* Settings).credits
    ? [
        guard(sql`EXISTS (SELECT 1 FROM organizations o WHERE o.id = ${organization} AND (o.unlimited = 1
          OR o.credits - (SELECT COALESCE(SUM(u.credits), 0) FROM usage u
            WHERE u.organization_id = o.id AND u.reserved_until > ${at}) >= ${amount}))`),
      ]
    : [];
  const allowed: Statement[] =
    person === null
      ? [guard(sql`EXISTS (SELECT 1 FROM organizations WHERE id = ${organization})`)]
      : [
          guard(sql`EXISTS (SELECT 1 FROM memberships
                            WHERE organization_id = ${organization} AND person_id = ${person})`),
          guard(sql`EXISTS (SELECT 1 FROM organizations o WHERE o.id = ${organization} AND (o.member_limit IS NULL
            OR o.member_limit - (SELECT COALESCE(SUM(u.credits), 0) FROM usage u
              WHERE u.organization_id = o.id AND u.person_id = ${person} AND u.at >= ${monthStart(now)}
                AND (u.reserved_until IS NULL OR u.reserved_until > ${at})) >= ${amount}))`),
        ];
  for (let attempt = 0; attempt < 3; attempt++) {
    const why = yield* refuse();
    if (why) return yield* why;
    const done = yield* guarded(
      [
        ...allowed,
        guard(sql`NOT EXISTS (SELECT 1 FROM usage
                              WHERE project_id = ${project.id} AND reference = ${reference}
                                AND (reserved_until > ${at} OR (reserved_until IS NULL AND credits > 0)))`),
        ...metered,
        sql`DELETE FROM usage WHERE project_id = ${project.id} AND reference = ${reference}`,
        sql`INSERT INTO usage (id, organization_id, person_id, project_id, reference, what, credits, reserved_until, at)
            VALUES (${id}, ${organization}, ${person}, ${project.id}, ${reference}, ${what}, ${amount}, ${until}, ${at})`,
      ],
      busy,
    ).pipe(
      Effect.as(true),
      Effect.catchTag("AccessRefused", () => Effect.succeed(false)),
    );
    if (done) {
      const { available } = yield* balance(organization, person);
      return { id, available: shown(available) };
    }
    const meanwhile = yield* repeated();
    if (meanwhile) return meanwhile;
  }
  return yield* busy();
});

/** Charges what the work came to. Safe to repeat. */
export const settle = Effect.fn("credits.settle")(function* (
  project: Project,
  { id, credits }: { id: string; credits: Credits },
) {
  const amount = yield* readAmount(credits);

  const row = yield* first<{ organization_id: string; person_id: string | null }>(
    sql`SELECT organization_id, person_id FROM usage WHERE id = ${id} AND project_id = ${project.id}`,
  );
  if (!row) return yield* refused("not_found", "There is no such reservation.");
  const open = sql`EXISTS (SELECT 1 FROM usage WHERE id = ${id} AND reserved_until IS NOT NULL)`;
  const charge: Statement = {
    sql: `UPDATE organizations SET credits = credits - ? WHERE id = ? AND unlimited = 0 AND ${open.sql}`,
    params: [amount, row.organization_id, ...(open.params ?? [])],
  };
  // In this order: the second statement is what makes a repeated call find nothing to do.
  yield* batch([
    ...((yield* Settings).credits ? [charge] : []),
    sql`UPDATE usage SET credits = ${amount}, reserved_until = NULL
        WHERE id = ${id} AND reserved_until IS NOT NULL`,
  ]);
  const { available } = yield* balance(row.organization_id, row.person_id);
  return { available: shown(available) };
});

const readAmount = Effect.fnUntraced(function* (credits: number) {
  if (!(credits >= 0 && credits <= MOST))
    return yield* refused("invalid", `Credits must be a number from 0 to ${MOST}.`);
  // Up, so that a thousand tiny pieces of work are not free.
  return Math.ceil(Number((credits * 1000).toFixed(6)));
});

interface Grant {
  credits: number;
  note: string;
  reference: string;
}
/** By hand. */
export const addCredits = Effect.fn("credits.addCredits")(function* (
  by: Account,
  organization: string,
  grant: Grant,
) {
  if (!by.operator)
    return yield* refused("forbidden", "Only the operator of this server can add credits.");
  yield* grantCredits(by.id, organization, grant);
});

/**
 * Adds credits: bought, part of a subscription, or a gift. The same `reference` counts once, so a
 * payment message that arrives twice adds nothing and fails with `conflict`.
 */
export const grantCredits = Effect.fn("credits.grantCredits")(function* (
  person: string,
  organization: string,
  { credits, note, reference }: Grant,
) {
  if (!(credits > 0 && credits <= MOST))
    return yield* refused("invalid", "Enter how many credits to add.");
  const amount = toStored(credits);
  yield* guarded(
    [
      guard(sql`EXISTS (SELECT 1 FROM organizations WHERE id = ${organization})`),
      guard(sql`NOT EXISTS (SELECT 1 FROM credit_grants WHERE reference = ${reference})`),
      sql`INSERT INTO credit_grants (id, organization_id, credits, note, reference, at)
          VALUES (${yield* newId("crd")}, ${organization}, ${amount}, ${note}, ${reference}, ${(yield* currentTime).toISOString()})`,
      sql`UPDATE organizations SET credits = credits + ${amount} WHERE id = ${organization}`,
      yield* logged(organization, person, "credits.added", { credits, note }),
    ],
    Effect.fnUntraced(function* () {
      return (yield* first(
        sql`SELECT 1 AS found FROM credit_grants WHERE reference = ${reference}`,
      ))
        ? refused("conflict", "These credits were added already.")
        : refused("not_found", "There is no such organization.");
    }),
  );
});

/** For an organization that pays in another way. What it uses is still written down. */
export const setUnlimited = Effect.fn("credits.setUnlimited")(function* (
  by: Account,
  organization: string,
  unlimited: boolean,
) {
  if (!by.operator)
    return yield* refused("forbidden", "Only the operator of this server can change this.");
  yield* batch([
    sql`UPDATE organizations SET unlimited = ${unlimited ? 1 : 0} WHERE id = ${organization}`,
  ]);
});

/** Who did it, for people. */
const WHO = `CASE WHEN u.person_id IS NULL THEN 'In the background' ELSE COALESCE(p.name, 'Removed') END`;

export interface UsageLine {
  name: string;
  credits: Credits;
  times: number;
}
export interface UsageReport {
  total: Credits;
  byPerson: UsageLine[];
  byProject: UsageLine[];
  recent: {
    at: string;
    person: string;
    project: string;
    what: string;
    credits: Credits;
    open: boolean;
  }[];
}
/** Since the start of the month. `person` shows only theirs, which is all that a member may see. */
export const usageReport = Effect.fn("credits.usageReport")(function* (
  organization: string,
  person: string | null,
) {
  const since = monthStart(yield* currentTime);
  const [only, params] = person ? [" AND u.person_id = ?", [person]] : ["", []];
  const grouped = Effect.fnUntraced(function* (name: string, join: string) {
    const rows = yield* all<UsageLine>({
      sql: `SELECT ${name} AS name, SUM(u.credits) AS credits, COUNT(*) AS times
            FROM usage u ${join}
            WHERE u.organization_id = ? AND u.at >= ? AND u.reserved_until IS NULL${only}
            GROUP BY ${name} ORDER BY credits DESC, name LIMIT 100`,
      params: [organization, since, ...params],
    });
    return rows.map((row) => ({ ...row, credits: fromStored(row.credits) }));
  });
  const [byPerson, byProject, recent] = yield* Effect.all(
    [
      grouped(WHO, "LEFT JOIN auth_user p ON p.id = u.person_id"),
      grouped("COALESCE(j.name, 'Removed')", "LEFT JOIN projects j ON j.id = u.project_id"),
      all<{
        at: string;
        person: string;
        project: string;
        what: string;
        credits: number;
        open: number;
      }>({
        sql: `SELECT u.at, ${WHO} AS person, COALESCE(j.name, 'Removed') AS project,
              u.what, u.credits, CASE WHEN u.reserved_until IS NULL THEN 0 ELSE 1 END AS open
            FROM usage u LEFT JOIN auth_user p ON p.id = u.person_id LEFT JOIN projects j ON j.id = u.project_id
            WHERE u.organization_id = ?${only} ORDER BY u.at DESC, u.id LIMIT 50`,
        params: [organization, ...params],
      }),
    ],
    { concurrency: 8 },
  );
  return {
    total: byProject.reduce((sum, line) => sum + toStored(line.credits), 0) / 1000,
    byPerson,
    byProject,
    recent: recent.map((row) => ({
      ...row,
      credits: fromStored(row.credits),
      open: row.open === 1,
    })),
  };
});
