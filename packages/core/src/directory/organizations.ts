/** Organizations, their members, groups and rules. */

import type { OrganizationRole, Rules } from "@agent-access/client";
import { Effect } from "effect";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, Settings } from "../host.ts";
import type { Statement } from "../ports.ts";
import { newId } from "../tokens.ts";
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
const toOrganization = Effect.fnUntraced(function* (row: OrganizationRow) {
  const { credits } = yield* Settings;
  return {
    id: row.id,
    name: row.name,
    rules: rulesOf(row),
    credits: credits && !row.unlimited ? fromStored(row.credits) : null,
    memberLimit: row.member_limit === null ? null : fromStored(row.member_limit),
  };
});

const missing = () => refused("not_found", "There is no such organization, or you are not in it.");
/** Said when a page was open while someone else changed the same thing. */
const stale = () => refused("conflict", "Someone changed this first. Reload the page.");

export const roleIn = Effect.fn("organizations.roleIn")(function* (
  organization: string,
  person: string,
) {
  const row = yield* first<{ role: OrganizationRole }>(
    sql`SELECT role FROM memberships
        WHERE organization_id = ${organization} AND person_id = ${person}`,
  );
  return row?.role ?? null;
});

/** For members, and for the operator, who needs no membership to put something right. */
export const openOrganization = Effect.fn("organizations.openOrganization")(function* (
  person: Account,
  id: string,
) {
  const row = yield* first<OrganizationRow>(sql`SELECT * FROM organizations WHERE id = ${id}`);
  const role = person.operator ? "admin" : yield* roleIn(id, person.id);
  if (!row || !role) return yield* missing();
  return { ...(yield* toOrganization(row)), role };
});
/** The way to everything that changes an organization. */
export const administer = Effect.fn("organizations.administer")(function* (
  person: Account,
  id: string,
) {
  const organization = yield* openOrganization(person, id);
  if (organization.role !== "admin")
    return yield* refused("forbidden", `Only admins of ${organization.name} can do this.`);
  return organization;
});

export interface OrganizationSummary extends Organization {
  role: OrganizationRole;
  people: number;
}
export const organizationsOf = Effect.fn("organizations.organizationsOf")(function* (
  person: string,
) {
  const rows = yield* all<OrganizationRow & { role: OrganizationRole; people: number }>(
    sql`SELECT o.*, m.role, (SELECT COUNT(*) FROM memberships c WHERE c.organization_id = o.id) AS people
        FROM memberships m JOIN organizations o ON o.id = m.organization_id
        WHERE m.person_id = ${person} ORDER BY LOWER(o.name), o.id`,
  );
  return yield* Effect.forEach(
    rows,
    (row) =>
      Effect.map(
        toOrganization(row),
        (organization): OrganizationSummary => ({
          ...organization,
          role: row.role,
          people: row.people,
        }),
      ),
    { concurrency: 1 },
  );
});
export const everyOrganization = Effect.fn("organizations.everyOrganization")(function* () {
  const rows = yield* all<OrganizationRow & { people: number }>(
    sql`SELECT o.*, (SELECT COUNT(*) FROM memberships c WHERE c.organization_id = o.id) AS people
        FROM organizations o ORDER BY LOWER(o.name), o.id LIMIT 1000`,
  );
  return yield* Effect.forEach(
    rows,
    (row) =>
      Effect.map(toOrganization(row), (organization) => ({ ...organization, people: row.people })),
    { concurrency: 1 },
  );
});

export const mayCreateOrganizations = Effect.fn("organizations.mayCreateOrganizations")(function* (
  person: Account,
) {
  const { signUp } = yield* Settings;
  return person.operator || (signUp === "anyone" && person.confirmed);
});

const MOST_OWN = 10;
export const createOrganization = Effect.fn("organizations.createOrganization")(function* (
  person: Account,
  name: string,
) {
  if (!(yield* mayCreateOrganizations(person)))
    return yield* refused("forbidden", "Only the operator of this server can make organizations.");
  const id = yield* newId("org");
  const at = (yield* currentTime).toISOString();
  yield* guarded(
    [
      ...(person.operator
        ? []
        : [
            guard(sql`(SELECT COUNT(*) FROM memberships
                       WHERE person_id = ${person.id} AND role = 'admin') < ${MOST_OWN}`),
          ]),
      sql`INSERT INTO organizations (id, name, created_at) VALUES (${id}, ${yield* readName(name, "the organization")}, ${at})`,
      sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
          VALUES (${id}, ${person.id}, 'admin', ${at})`,
      standardPermits(id),
      yield* logged(id, person.id, "organization.created", {}),
    ],
    () => refused("forbidden", `You run ${MOST_OWN} organizations already, which is the most.`),
  );
  return id;
});

/** First sign-in with a company account. The operator runs the organization until they name an admin. */
export const joinThroughProvider = Effect.fn("organizations.joinThroughProvider")(function* (
  provider: { id: string; organization: string },
  { id: person, subject }: { id: string; subject: string },
) {
  const removed = yield* first(
    sql`SELECT 1 AS found FROM removed_accounts
        WHERE provider_id = ${provider.id} AND account_id = ${subject}`,
  );
  if (removed) return;
  const at = (yield* currentTime).toISOString();
  const name = (yield* personById(person))?.name ?? "";
  const id = yield* newId("org");
  yield* batch([
    sql`INSERT INTO organizations (id, name, provider_id, created_at)
        VALUES (${id}, ${yield* readName(provider.organization, "the organization")}, ${provider.id}, ${at})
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
        SELECT ${yield* newId("act")}, id, ${at}, ${person}, 'member.joined',
               ${JSON.stringify({ name, role: "member" })}
        FROM organizations WHERE provider_id = ${provider.id}`,
  ]);
});

export const rename = Effect.fn("organizations.rename")(function* (
  by: Account,
  id: string,
  to: string,
) {
  yield* administer(by, id);
  const name = yield* readName(to, "the organization");
  yield* batch([
    sql`UPDATE organizations SET name = ${name} WHERE id = ${id}`,
    yield* logged(id, by.id, "organization.renamed", { name }),
  ]);
});
export const setRules = Effect.fn("organizations.setRules")(function* (
  by: Account,
  id: string,
  rules: Rules,
) {
  yield* administer(by, id);
  yield* batch([
    sql`UPDATE organizations SET share_outside = ${rules.shareOutside ? 1 : 0},
          share_publicly = ${rules.sharePublicly ? 1 : 0} WHERE id = ${id}`,
    yield* logged(id, by.id, "rules.changed", rules),
  ]);
});
export const setMemberLimit = Effect.fn("organizations.setMemberLimit")(function* (
  by: Account,
  id: string,
  credits: number | null,
) {
  yield* administer(by, id);
  if (credits !== null && !(credits >= 0 && credits <= 1e9))
    return yield* refused("invalid", "Enter how many credits, or leave it empty for no limit.");
  yield* batch([
    sql`UPDATE organizations SET member_limit = ${credits === null ? null : toStored(credits)} WHERE id = ${id}`,
    yield* logged(id, by.id, "limit.changed", { credits }),
  ]);
});

export interface Member {
  id: string;
  name: string;
  email: string;
  confirmed: boolean;
  role: OrganizationRole;
  joinedAt: string;
}
export const members = Effect.fn("organizations.members")(function* (organization: string) {
  const rows = yield* all<Omit<Member, "confirmed"> & { confirmed: number }>(
    sql`SELECT p.id, p.name, p.email, p.email_verified AS confirmed, m.role, m.joined_at AS "joinedAt"
        FROM memberships m JOIN auth_user p ON p.id = m.person_id
        WHERE m.organization_id = ${organization} ORDER BY LOWER(p.name), p.id LIMIT 2000`,
  );
  return rows.map((row) => ({ ...row, confirmed: row.confirmed === 1 }));
});

/** Holds when somebody other than this person is an admin. */
const anotherAdmin = (organization: string, person: string) =>
  guard(sql`EXISTS (SELECT 1 FROM memberships WHERE organization_id = ${organization}
                    AND role = 'admin' AND person_id <> ${person})`);
const isMember = (organization: string, person: string) =>
  guard(sql`EXISTS (SELECT 1 FROM memberships
                    WHERE organization_id = ${organization} AND person_id = ${person})`);

const changeMember = Effect.fnUntraced(function* (
  organization: string,
  person: string,
  keepsAdmin: boolean,
  statements: (person: Account) => Effect.Effect<Statement[]>,
) {
  const found = yield* personById(person);
  if (!found || !(yield* roleIn(organization, person)))
    return yield* refused("not_found", "That person is no longer in this organization.");
  yield* guarded(
    [
      isMember(organization, person),
      ...(keepsAdmin ? [] : [anotherAdmin(organization, person)]),
      ...(yield* statements(found)),
    ],
    () => refused("conflict", `${found.name} is the only admin. Make someone else an admin first.`),
  );
});

export const setRole = Effect.fn("organizations.setRole")(function* (
  by: Account,
  organization: string,
  person: string,
  role: OrganizationRole,
) {
  yield* administer(by, organization);
  yield* changeMember(
    organization,
    person,
    role === "admin",
    Effect.fnUntraced(function* ({ name }) {
      return [
        sql`UPDATE memberships SET role = ${role}
        WHERE organization_id = ${organization} AND person_id = ${person}`,
        yield* logged(organization, by.id, "member.role", { name, role }),
      ];
    }),
  );
});

/** Ends what was shared with them as a colleague, and the agents that worked for the organization. */
export const removeMember = Effect.fn("organizations.removeMember")(function* (
  by: Account,
  organization: string,
  person: string,
) {
  if (by.id === person) yield* openOrganization(by, organization);
  else yield* administer(by, organization);
  yield* changeMember(
    organization,
    person,
    false,
    Effect.fnUntraced(function* ({ name, email }) {
      return [
        sql`DELETE FROM memberships WHERE organization_id = ${organization} AND person_id = ${person}`,
        sql`DELETE FROM group_members WHERE person_id = ${person}
        AND group_id IN (SELECT id FROM people_groups WHERE organization_id = ${organization})`,
        sql`DELETE FROM connections WHERE organization_id = ${organization} AND person_id = ${person}`,
        sql`DELETE FROM product_permits WHERE principal = ${`member:${organization}:${person}`}`,
        // Otherwise they would keep what they were invited to from outside before they joined, or come
        // back with a link that they have not used.
        sql`DELETE FROM invitations WHERE organization_id = ${organization}
        AND (accepted_by = ${person} OR email = ${email})`,
        yield* logged(organization, by.id, "member.removed", { name }),
      ];
    }),
  );
});

export interface Group {
  id: string;
  name: string;
  people: number;
}
export const groups = Effect.fn("organizations.groups")(function* (organization: string) {
  return yield* all<Group>(
    sql`SELECT g.id, g.name, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS people
        FROM people_groups g WHERE g.organization_id = ${organization} ORDER BY LOWER(g.name), g.id LIMIT 500`,
  );
});
export const groupMembers = Effect.fn("organizations.groupMembers")(function* (group: string) {
  const rows = yield* all<{ person_id: string }>(
    sql`SELECT person_id FROM group_members WHERE group_id = ${group}`,
  );
  return rows.map((row) => row.person_id);
});
const groupNamed = Effect.fnUntraced(function* (organization: string, id: string) {
  const row = yield* first<{ name: string }>(
    sql`SELECT name FROM people_groups WHERE id = ${id} AND organization_id = ${organization}`,
  );
  if (!row) return yield* refused("not_found", "That group is no longer here. Reload the page.");
  return row.name;
});

export const createGroup = Effect.fn("organizations.createGroup")(function* (
  by: Account,
  organization: string,
  given: string,
) {
  yield* administer(by, organization);
  const name = yield* readName(given, "the group", 60);
  const id = yield* newId("grp");
  yield* guarded(
    [
      guard(sql`NOT EXISTS (SELECT 1 FROM people_groups
                            WHERE organization_id = ${organization} AND LOWER(name) = LOWER(${name}))`),
      sql`INSERT INTO people_groups (id, organization_id, name, created_at)
          VALUES (${id}, ${organization}, ${name}, ${(yield* currentTime).toISOString()})`,
      yield* logged(organization, by.id, "group.created", { group: name }),
    ],
    () => refused("conflict", `There is a group called "${name}" already.`),
  );
  return id;
});
export const removeGroup = Effect.fn("organizations.removeGroup")(function* (
  by: Account,
  organization: string,
  id: string,
) {
  yield* administer(by, organization);
  const group = yield* groupNamed(organization, id);
  yield* batch([
    sql`DELETE FROM group_members WHERE group_id = ${id}`,
    sql`DELETE FROM people_groups WHERE id = ${id}`,
    sql`DELETE FROM product_permits WHERE principal = ${`group:${id}`}`,
    yield* logged(organization, by.id, "group.removed", { group }),
  ]);
});
export const putInGroup = Effect.fn("organizations.putInGroup")(function* (
  by: Account,
  organization: string,
  id: string,
  person: string,
) {
  yield* administer(by, organization);
  const group = yield* groupNamed(organization, id);
  const name = (yield* personById(person))?.name ?? "";
  yield* guarded(
    [
      isMember(organization, person),
      guard(sql`EXISTS (SELECT 1 FROM people_groups WHERE id = ${id})`),
      guard(
        sql`NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = ${id} AND person_id = ${person})`,
      ),
      sql`INSERT INTO group_members (group_id, person_id) VALUES (${id}, ${person})`,
      yield* logged(organization, by.id, "group.joined", { group, name }),
    ],
    stale,
  );
});
export const takeOutOfGroup = Effect.fn("organizations.takeOutOfGroup")(function* (
  by: Account,
  organization: string,
  id: string,
  person: string,
) {
  yield* administer(by, organization);
  const group = yield* groupNamed(organization, id);
  const name = (yield* personById(person))?.name ?? "";
  yield* batch([
    sql`DELETE FROM group_members WHERE group_id = ${id} AND person_id = ${person}`,
    yield* logged(organization, by.id, "group.left", { group, name }),
  ]);
});
