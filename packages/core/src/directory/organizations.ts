/** Organizations, their members, groups and rules. */
import { AccessError, type OrganizationRole, type Rules } from "@agent-access/client";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { newId } from "../ids.ts";
import type { Context, Statement } from "../ports.ts";
import { logged } from "./activity.ts";
import { type Account, personById, readName } from "./people.ts";
import { standardPermits } from "./projects.ts";

export interface Organization {
  id: string;
  name: string;
  rules: Rules;
  /** Null: work is never refused for lack of credits. */
  credits: number | null;
  /** Most that one member may use in a month. Null for no limit. */
  memberLimit: number | null;
}
interface OrganizationRow {
  id: string;
  name: string;
  share_outside: number;
  share_publicly: number;
  credits: number;
  unlimited: number;
  member_limit: number | null;
}
/** Credits are stored in thousandths, so that sums stay exact. */
export const toStored = (credits: number) => Math.round(credits * 1000);
export const fromStored = (credits: number) => credits / 1000;

export const rulesOf = (row: Pick<OrganizationRow, "share_outside" | "share_publicly">): Rules => ({
  shareOutside: row.share_outside === 1,
  sharePublicly: row.share_publicly === 1,
});
const toOrganization = ({ config }: Context, row: OrganizationRow): Organization => ({
  id: row.id,
  name: row.name,
  rules: rulesOf(row),
  credits: config.credits && !row.unlimited ? fromStored(row.credits) : null,
  memberLimit: row.member_limit === null ? null : fromStored(row.member_limit),
});

const missing = () =>
  new AccessError("not_found", "There is no such organization, or you are not in it.");
/** Said when a page was open while someone else changed the same thing. */
const stale = () => new AccessError("conflict", "Someone changed this first. Reload the page.");

export async function roleIn({ ports }: Context, organization: string, person: string) {
  const row = await first<{ role: OrganizationRole }>(
    ports.db,
    sql`SELECT role FROM memberships
        WHERE organization_id = ${organization} AND person_id = ${person}`,
  );
  return row?.role ?? null;
}

/** For members, and for the operator, who needs no membership to put something right. */
export async function openOrganization(
  ctx: Context,
  person: Account,
  id: string,
): Promise<Organization & { role: OrganizationRole }> {
  const row = await first<OrganizationRow>(
    ctx.ports.db,
    sql`SELECT * FROM organizations WHERE id = ${id}`,
  );
  const role = person.operator ? "admin" : await roleIn(ctx, id, person.id);
  if (!row || !role) throw missing();
  return { ...toOrganization(ctx, row), role };
}
/** The way to everything that changes an organization. */
export async function administer(ctx: Context, person: Account, id: string) {
  const organization = await openOrganization(ctx, person, id);
  if (organization.role !== "admin")
    throw new AccessError("forbidden", `Only admins of ${organization.name} can do this.`);
  return organization;
}

export interface OrganizationSummary extends Organization {
  role: OrganizationRole;
  people: number;
}
export async function organizationsOf(ctx: Context, person: string) {
  const rows = await all<OrganizationRow & { role: OrganizationRole; people: number }>(
    ctx.ports.db,
    sql`SELECT o.*, m.role, (SELECT COUNT(*) FROM memberships c WHERE c.organization_id = o.id) AS people
        FROM memberships m JOIN organizations o ON o.id = m.organization_id
        WHERE m.person_id = ${person} ORDER BY LOWER(o.name), o.id`,
  );
  return rows.map(
    (row): OrganizationSummary => ({
      ...toOrganization(ctx, row),
      role: row.role,
      people: row.people,
    }),
  );
}
export async function everyOrganization(ctx: Context) {
  const rows = await all<OrganizationRow & { people: number }>(
    ctx.ports.db,
    sql`SELECT o.*, (SELECT COUNT(*) FROM memberships c WHERE c.organization_id = o.id) AS people
        FROM organizations o ORDER BY LOWER(o.name), o.id LIMIT 1000`,
  );
  return rows.map((row) => ({ ...toOrganization(ctx, row), people: row.people }));
}

export const mayCreateOrganizations = ({ config }: Context, person: Account) =>
  person.operator || (config.signUp === "anyone" && person.confirmed);

const MOST_OWN = 10;
export async function createOrganization(ctx: Context, person: Account, name: string) {
  if (!mayCreateOrganizations(ctx, person))
    throw new AccessError("forbidden", "Only the operator of this server can make organizations.");
  const id = newId("org");
  const at = ctx.ports.now().toISOString();
  await guarded(
    ctx.ports.db,
    [
      ...(person.operator
        ? []
        : [
            guard(sql`(SELECT COUNT(*) FROM memberships
                       WHERE person_id = ${person.id} AND role = 'admin') < ${MOST_OWN}`),
          ]),
      sql`INSERT INTO organizations (id, name, created_at) VALUES (${id}, ${readName(name, "the organization")}, ${at})`,
      sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
          VALUES (${id}, ${person.id}, 'admin', ${at})`,
      standardPermits(id),
      logged(ctx, id, person.id, "organization.created", {}),
    ],
    () =>
      new AccessError("forbidden", `You run ${MOST_OWN} organizations already, which is the most.`),
  );
  return id;
}

/** First sign-in with a company account. The operator runs the organization until they name an admin. */
export async function joinThroughProvider(
  ctx: Context,
  provider: { id: string; organization: string },
  { id: person, subject }: { id: string; subject: string },
) {
  const removed = await first(
    ctx.ports.db,
    sql`SELECT 1 AS found FROM removed_accounts
        WHERE provider_id = ${provider.id} AND account_id = ${subject}`,
  );
  if (removed) return;
  const at = ctx.ports.now().toISOString();
  const name = (await personById(ctx, person))?.name ?? "";
  const id = newId("org");
  await ctx.ports.db.batch([
    sql`INSERT INTO organizations (id, name, provider_id, created_at)
        VALUES (${id}, ${readName(provider.organization, "the organization")}, ${provider.id}, ${at})
        ON CONFLICT (provider_id) DO NOTHING`,
    standardPermits(id),
    sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
        SELECT o.id, p.id, 'admin', ${at} FROM organizations o, auth_user p
        WHERE o.provider_id = ${provider.id} AND p.is_admin = 1
          AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = o.id)`,
    sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
        SELECT id, ${person}, 'member', ${at} FROM organizations WHERE provider_id = ${provider.id}
        ON CONFLICT (organization_id, person_id) DO NOTHING`,
    sql`INSERT INTO activity (id, organization_id, at, person_id, action, detail)
        SELECT ${newId("act")}, id, ${at}, ${person}, 'member.joined',
               ${JSON.stringify({ name, role: "member" })}
        FROM organizations WHERE provider_id = ${provider.id}`,
  ]);
}

export async function rename(ctx: Context, by: Account, id: string, to: string) {
  await administer(ctx, by, id);
  const name = readName(to, "the organization");
  await ctx.ports.db.batch([
    sql`UPDATE organizations SET name = ${name} WHERE id = ${id}`,
    logged(ctx, id, by.id, "organization.renamed", { name }),
  ]);
}
export async function setRules(ctx: Context, by: Account, id: string, rules: Rules) {
  await administer(ctx, by, id);
  await ctx.ports.db.batch([
    sql`UPDATE organizations SET share_outside = ${rules.shareOutside ? 1 : 0},
          share_publicly = ${rules.sharePublicly ? 1 : 0} WHERE id = ${id}`,
    logged(ctx, id, by.id, "rules.changed", rules),
  ]);
}
export async function setMemberLimit(
  ctx: Context,
  by: Account,
  id: string,
  credits: number | null,
) {
  await administer(ctx, by, id);
  if (credits !== null && !(credits >= 0 && credits <= 1e9))
    throw new AccessError("invalid", "Enter how many credits, or leave it empty for no limit.");
  await ctx.ports.db.batch([
    sql`UPDATE organizations SET member_limit = ${credits === null ? null : toStored(credits)} WHERE id = ${id}`,
    logged(ctx, id, by.id, "limit.changed", { credits }),
  ]);
}

export interface Member {
  id: string;
  name: string;
  email: string;
  confirmed: boolean;
  role: OrganizationRole;
  joinedAt: string;
}
export async function members({ ports }: Context, organization: string): Promise<Member[]> {
  const rows = await all<Omit<Member, "confirmed"> & { confirmed: number }>(
    ports.db,
    sql`SELECT p.id, p.name, p.email, p.email_verified AS confirmed, m.role, m.joined_at AS "joinedAt"
        FROM memberships m JOIN auth_user p ON p.id = m.person_id
        WHERE m.organization_id = ${organization} ORDER BY LOWER(p.name), p.id LIMIT 2000`,
  );
  return rows.map((row) => ({ ...row, confirmed: row.confirmed === 1 }));
}

/** Holds when somebody other than this person is an admin. */
const anotherAdmin = (organization: string, person: string) =>
  guard(sql`EXISTS (SELECT 1 FROM memberships WHERE organization_id = ${organization}
                    AND role = 'admin' AND person_id <> ${person})`);
const isMember = (organization: string, person: string) =>
  guard(sql`EXISTS (SELECT 1 FROM memberships
                    WHERE organization_id = ${organization} AND person_id = ${person})`);

async function changeMember(
  ctx: Context,
  organization: string,
  person: string,
  keepsAdmin: boolean,
  statements: (person: Account) => Statement[],
) {
  const found = await personById(ctx, person);
  if (!found || !(await roleIn(ctx, organization, person)))
    throw new AccessError("not_found", "That person is no longer in this organization.");
  await guarded(
    ctx.ports.db,
    [
      isMember(organization, person),
      ...(keepsAdmin ? [] : [anotherAdmin(organization, person)]),
      ...statements(found),
    ],
    () =>
      new AccessError(
        "conflict",
        `${found.name} is the only admin. Make someone else an admin first.`,
      ),
  );
}

export async function setRole(
  ctx: Context,
  by: Account,
  organization: string,
  person: string,
  role: OrganizationRole,
) {
  await administer(ctx, by, organization);
  await changeMember(ctx, organization, person, role === "admin", ({ name }) => [
    sql`UPDATE memberships SET role = ${role}
        WHERE organization_id = ${organization} AND person_id = ${person}`,
    logged(ctx, organization, by.id, "member.role", { name, role }),
  ]);
}

/** Ends what was shared with them as a colleague, and the agents that worked for the organization. */
export async function removeMember(
  ctx: Context,
  by: Account,
  organization: string,
  person: string,
) {
  if (by.id === person) await openOrganization(ctx, by, organization);
  else await administer(ctx, by, organization);
  await changeMember(ctx, organization, person, false, ({ name, email }) => [
    sql`DELETE FROM memberships WHERE organization_id = ${organization} AND person_id = ${person}`,
    sql`DELETE FROM group_members WHERE person_id = ${person}
        AND group_id IN (SELECT id FROM people_groups WHERE organization_id = ${organization})`,
    sql`DELETE FROM connections WHERE organization_id = ${organization} AND person_id = ${person}`,
    sql`DELETE FROM product_permits WHERE principal = ${`member:${organization}:${person}`}`,
    // Otherwise they would keep what they were invited to from outside before they joined, or come
    // back with a link that they have not used.
    sql`DELETE FROM invitations WHERE organization_id = ${organization}
        AND (accepted_by = ${person} OR email = ${email})`,
    logged(ctx, organization, by.id, "member.removed", { name }),
  ]);
}

export interface Group {
  id: string;
  name: string;
  people: number;
}
export const groups = ({ ports }: Context, organization: string) =>
  all<Group>(
    ports.db,
    sql`SELECT g.id, g.name, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS people
        FROM people_groups g WHERE g.organization_id = ${organization} ORDER BY LOWER(g.name), g.id LIMIT 500`,
  );
export async function groupMembers({ ports }: Context, group: string): Promise<string[]> {
  const rows = await all<{ person_id: string }>(
    ports.db,
    sql`SELECT person_id FROM group_members WHERE group_id = ${group}`,
  );
  return rows.map((row) => row.person_id);
}
async function groupNamed({ ports }: Context, organization: string, id: string) {
  const row = await first<{ name: string }>(
    ports.db,
    sql`SELECT name FROM people_groups WHERE id = ${id} AND organization_id = ${organization}`,
  );
  if (!row) throw new AccessError("not_found", "That group is no longer here. Reload the page.");
  return row.name;
}

export async function createGroup(ctx: Context, by: Account, organization: string, given: string) {
  await administer(ctx, by, organization);
  const name = readName(given, "the group", 60);
  const id = newId("grp");
  await guarded(
    ctx.ports.db,
    [
      guard(sql`NOT EXISTS (SELECT 1 FROM people_groups
                            WHERE organization_id = ${organization} AND LOWER(name) = LOWER(${name}))`),
      sql`INSERT INTO people_groups (id, organization_id, name, created_at)
          VALUES (${id}, ${organization}, ${name}, ${ctx.ports.now().toISOString()})`,
      logged(ctx, organization, by.id, "group.created", { group: name }),
    ],
    () => new AccessError("conflict", `There is a group called "${name}" already.`),
  );
  return id;
}
export async function removeGroup(ctx: Context, by: Account, organization: string, id: string) {
  await administer(ctx, by, organization);
  const group = await groupNamed(ctx, organization, id);
  await ctx.ports.db.batch([
    sql`DELETE FROM group_members WHERE group_id = ${id}`,
    sql`DELETE FROM people_groups WHERE id = ${id}`,
    sql`DELETE FROM product_permits WHERE principal = ${`group:${id}`}`,
    logged(ctx, organization, by.id, "group.removed", { group }),
  ]);
}
export async function putInGroup(
  ctx: Context,
  by: Account,
  organization: string,
  id: string,
  person: string,
) {
  await administer(ctx, by, organization);
  const group = await groupNamed(ctx, organization, id);
  const name = (await personById(ctx, person))?.name ?? "";
  await guarded(
    ctx.ports.db,
    [
      isMember(organization, person),
      guard(sql`EXISTS (SELECT 1 FROM people_groups WHERE id = ${id})`),
      guard(
        sql`NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = ${id} AND person_id = ${person})`,
      ),
      sql`INSERT INTO group_members (group_id, person_id) VALUES (${id}, ${person})`,
      logged(ctx, organization, by.id, "group.joined", { group, name }),
    ],
    stale,
  );
}
export async function takeOutOfGroup(
  ctx: Context,
  by: Account,
  organization: string,
  id: string,
  person: string,
) {
  await administer(ctx, by, organization);
  const group = await groupNamed(ctx, organization, id);
  const name = (await personById(ctx, person))?.name ?? "";
  await ctx.ports.db.batch([
    sql`DELETE FROM group_members WHERE group_id = ${id} AND person_id = ${person}`,
    logged(ctx, organization, by.id, "group.left", { group, name }),
  ]);
}
