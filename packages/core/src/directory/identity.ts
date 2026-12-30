/** Who somebody is right now, for the projects. Everything here is read, never changed. */
import {
  AccessError,
  type Identity,
  type Listed,
  type Members,
  type Membership,
  type OrganizationRole,
  type Person,
  type Principal,
  type Rules,
} from "@agent-access/client";
import { all, chunks, first, sql } from "../db/sql.ts";
import type { Context, SqlValue, Statement } from "../ports.ts";
import { roleIn, rulesOf } from "./organizations.ts";
import { personById } from "./people.ts";

export const memberPrincipal = (organization: string, person: string): Principal =>
  `member:${organization}:${person}`;

/** What an agent works for. Null for what belongs to the person and to no organization. */
export interface Within {
  organization: string | null;
}

/** `within` leaves out everything that the agent does not work for. */
export async function identityOf(
  ctx: Context,
  id: string,
  within?: Within,
): Promise<Identity | null> {
  const { db } = ctx.ports;
  const account = await personById(ctx, id);
  if (!account) return null;
  type OrganizationRow = {
    id: string;
    name: string;
    role: OrganizationRole;
    share_outside: number;
    share_publicly: number;
  };
  const [organizations, groups, invitations] = await Promise.all([
    all<OrganizationRow>(
      db,
      sql`SELECT o.id, o.name, m.role, o.share_outside, o.share_publicly
          FROM memberships m JOIN organizations o ON o.id = m.organization_id
          WHERE m.person_id = ${id} ORDER BY LOWER(o.name), o.id`,
    ),
    all<{ id: string; organization: string }>(
      db,
      sql`SELECT g.id, g.organization_id AS organization
          FROM group_members m JOIN people_groups g ON g.id = m.group_id
          JOIN memberships o ON o.organization_id = g.organization_id AND o.person_id = m.person_id
          WHERE m.person_id = ${id} ORDER BY g.id`,
    ),
    all<{ id: string }>(
      db,
      sql`SELECT i.id FROM invitations i JOIN organizations o ON o.id = i.organization_id
          WHERE i.accepted_by = ${id} AND i.role IS NULL AND o.share_outside = 1 ORDER BY i.id`,
    ),
  ]);
  const inside = (organization: string) => !within || organization === within.organization;
  const mine = organizations.filter((row) => inside(row.id));
  // Somebody's own things and invitations from elsewhere are not that organization's business.
  const personal = !within || within.organization === null;
  const own: Principal[] = personal ? [`person:${id}`] : [];
  const invited = personal ? invitations : [];
  const { name, email, confirmed, signedOutAt } = account;
  return {
    person: { id, name, email, confirmed },
    organizations: mine.map(
      (row): Membership => ({ id: row.id, name: row.name, role: row.role, rules: rulesOf(row) }),
    ),
    principals: [
      ...own,
      ...mine.flatMap((row): Principal[] => [
        memberPrincipal(row.id, id),
        `organization:${row.id}`,
      ]),
      ...groups
        .filter((row) => inside(row.organization))
        .map((row): Principal => `group:${row.id}`),
      ...invited.map((row): Principal => `invite:${row.id}`),
    ],
    signedOutAt,
  };
}

/** Of one organization, for a visitor who is not in it and so has no membership to read them from. */
export async function rulesOfOrganization({ ports }: Context, id: string): Promise<Rules> {
  const row = await first<{ share_outside: number; share_publicly: number }>(
    ports.db,
    sql`SELECT share_outside, share_publicly FROM organizations WHERE id = ${id}`,
  );
  if (!row) throw new AccessError("not_found", "There is no such organization.");
  return rulesOf(row);
}

const peopleText = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;
const MOST_FOUND = 20;

/** Whom a member may share with inside the organization. Empty for anyone who is not in it. */
export async function search(
  ctx: Context,
  { person, organization, text }: { person: string; organization: string; text: string },
): Promise<Listed[]> {
  if (!(await roleIn(ctx, organization, person))) return [];
  const { db } = ctx.ports;
  const wanted = text.trim().toLowerCase().slice(0, 100);
  // Means "contains" in every database, and nothing in the text has a special meaning.
  const has = (column: string): Statement =>
    wanted
      ? { sql: `REPLACE(LOWER(${column}), ?, '') <> LOWER(${column})`, params: [wanted] }
      : { sql: "1 = 1", params: [] };
  const query = (text: string, ...params: SqlValue[]): Statement => ({ sql: text, params });
  const [name, email, group, whole] = [has("p.name"), has("p.email"), has("g.name"), has("o.name")];
  const [organizations, groups, people] = await Promise.all([
    all<{ id: string; name: string; people: number }>(
      db,
      query(
        `SELECT o.id, o.name, (SELECT COUNT(*) FROM memberships m WHERE m.organization_id = o.id) AS people
         FROM organizations o WHERE o.id = ? AND ${whole.sql}`,
        ...[organization, ...(whole.params ?? [])],
      ),
    ),
    all<{ id: string; name: string; people: number }>(
      db,
      query(
        `SELECT g.id, g.name, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS people
         FROM people_groups g WHERE g.organization_id = ? AND ${group.sql}
         ORDER BY LOWER(g.name), g.id LIMIT ${MOST_FOUND}`,
        ...[organization, ...(group.params ?? [])],
      ),
    ),
    all<{ id: string; name: string; email: string }>(
      db,
      query(
        `SELECT p.id, p.name, p.email FROM memberships m JOIN auth_user p ON p.id = m.person_id
         WHERE m.organization_id = ? AND (${name.sql} OR ${email.sql})
         ORDER BY LOWER(p.name), p.id LIMIT ${MOST_FOUND}`,
        ...[organization, ...(name.params ?? []), ...(email.params ?? [])],
      ),
    ),
  ]);
  const listed: Listed[] = [
    ...organizations.map(
      (row): Listed => ({
        principal: `organization:${row.id}`,
        ...{ kind: "organization", name: row.name, detail: peopleText(row.people) },
        ...{ waiting: false, organization },
      }),
    ),
    ...groups.map(
      (row): Listed => ({
        principal: `group:${row.id}`,
        ...{ kind: "group", name: row.name, detail: peopleText(row.people) },
        ...{ waiting: false, organization },
      }),
    ),
    ...people.map(
      (row): Listed => ({
        principal: memberPrincipal(organization, row.id),
        ...{ kind: "person", name: row.name, detail: row.email, waiting: false, organization },
      }),
    ),
  ];
  return listed.slice(0, MOST_FOUND);
}

/** Names for what a project has stored. What is gone keeps its place, so it can be taken off a list. */
export async function describe(ctx: Context, principals: Principal[]): Promise<Listed[]> {
  const { db } = ctx.ports;
  const parsed = principals.map((principal) => {
    const [kind = "", first = "", second = ""] = principal.split(":");
    return { principal, kind, id: kind === "member" ? second : first, organization: first };
  });
  const lookUp = async <Row extends { id: string }>(
    kinds: string[],
    text: (list: string) => string,
  ) => {
    const ids = [...new Set(parsed.filter((p) => kinds.includes(p.kind)).map((p) => p.id))];
    const found = new Map<string, Row>();
    for (const part of chunks(ids, 90))
      for (const row of await all<Row>(db, {
        sql: text(part.map(() => "?").join(", ")),
        params: part,
      }))
        found.set(row.id, row);
    return found;
  };
  type Named = { id: string; name: string; people: number; organization: string };
  const [people, groups, organizations, invites, memberships] = await Promise.all([
    lookUp<{ id: string; name: string; email: string }>(
      ["person", "member"],
      (list) => `SELECT id, name, email FROM auth_user WHERE id IN (${list})`,
    ),
    lookUp<Named>(
      ["group"],
      (list) => `SELECT g.id, g.name, g.organization_id AS organization,
          (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS people
        FROM people_groups g WHERE g.id IN (${list})`,
    ),
    lookUp<Named>(
      ["organization"],
      (list) => `SELECT o.id, o.name, o.id AS organization,
          (SELECT COUNT(*) FROM memberships m WHERE m.organization_id = o.id) AS people
        FROM organizations o WHERE o.id IN (${list})`,
    ),
    lookUp<{ id: string; email: string; name: string | null; organization: string }>(
      ["invite"],
      (list) => `SELECT i.id, i.email, p.name, i.organization_id AS organization FROM invitations i
        LEFT JOIN auth_user p ON p.id = i.accepted_by WHERE i.id IN (${list})`,
    ),
    lookUp<{ id: string; organizations: string }>(
      ["member"],
      (list) => `SELECT person_id AS id, STRING_AGG(organization_id, ' ') AS organizations
        FROM memberships WHERE person_id IN (${list}) GROUP BY person_id`,
    ),
  ]);
  return parsed.map(({ principal, kind, id, organization }): Listed => {
    const gone = (name: string): Listed => ({
      principal,
      kind: kind === "group" || kind === "organization" || kind === "invite" ? kind : "person",
      name,
      detail: "No longer has access",
      waiting: false,
      organization: null,
    });
    switch (kind) {
      case "everyone":
        return {
          principal,
          ...{ kind, name: "Everyone", detail: "Anyone on the internet" },
          ...{ waiting: false, organization: null },
        };
      case "group":
      case "organization": {
        const row = (kind === "group" ? groups : organizations).get(id);
        return row
          ? {
              ...{ principal, kind, name: row.name, detail: peopleText(row.people) },
              ...{ waiting: false, organization: row.organization },
            }
          : gone(kind === "group" ? "Removed group" : "Removed organization");
      }
      case "invite": {
        const row = invites.get(id);
        if (!row) return gone("Withdrawn invitation");
        return {
          principal,
          ...{ kind, name: row.name ?? row.email, detail: row.name ? row.email : "Invited" },
          waiting: row.name === null,
          organization: row.organization,
        };
      }
      default: {
        const row = people.get(id);
        if (!row) return gone("Removed person");
        const left =
          kind === "member" &&
          !memberships.get(id)?.organizations.split(" ").includes(organization);
        return left
          ? gone(row.name)
          : {
              ...{ principal, kind: "person", name: row.name, detail: row.email, waiting: false },
              organization: kind === "member" ? organization : null,
            };
      }
    }
  });
}

const MOST_MEMBERS = 1_000;

/** The people behind principals, by the same rules as `identityOf`: who would have it right now. */
export async function membersOf(
  ctx: Context,
  principals: Principal[],
  offset = 0,
): Promise<Members[]> {
  const { db } = ctx.ports;
  const from = (rest: Statement): Promise<(Omit<Person, "confirmed"> & { confirmed: number })[]> =>
    all(db, {
      sql: `SELECT p.id, p.name, p.email, p.email_verified AS confirmed FROM auth_user p ${rest.sql}
            ORDER BY LOWER(p.name), p.id LIMIT ${MOST_MEMBERS + 1} OFFSET ?`,
      params: [...(rest.params ?? []), offset],
    });
  const behind = (principal: Principal): Statement | null => {
    const [kind, first = "", second = ""] = principal.split(":");
    switch (kind) {
      case "person":
        return sql`WHERE p.id = ${first}`;
      case "member":
        return sql`JOIN memberships m ON m.person_id = p.id
                   WHERE m.organization_id = ${first} AND p.id = ${second}`;
      case "organization":
        return sql`JOIN memberships m ON m.person_id = p.id WHERE m.organization_id = ${first}`;
      case "group":
        return sql`JOIN group_members g ON g.person_id = p.id
                   JOIN people_groups l ON l.id = g.group_id
                   JOIN memberships m ON m.organization_id = l.organization_id AND m.person_id = p.id
                   WHERE l.id = ${first}`;
      case "invite":
        return sql`JOIN invitations i ON i.accepted_by = p.id
                   JOIN organizations o ON o.id = i.organization_id
                   WHERE i.id = ${first} AND i.role IS NULL AND o.share_outside = 1`;
      default:
        return null;
    }
  };
  return Promise.all(
    principals.map(async (principal): Promise<Members> => {
      const rest = behind(principal);
      const rows = rest ? await from(rest) : [];
      return {
        principal,
        people: rows
          .slice(0, MOST_MEMBERS)
          .map((row) => ({ ...row, confirmed: Boolean(row.confirmed) })),
        more: rows.length > MOST_MEMBERS,
      };
    }),
  );
}
