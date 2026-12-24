/**
 * Invitations to an organization, and to single items from outside it. The link is emailed where there
 * is a mail server, and always shown to whoever invites, who can pass it on. It works once, for the
 * address it was made for.
 */
import { AccessError, type Invited, type OrganizationRole } from "@agent-access/client";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { hashToken, newId, newToken } from "../ids.ts";
import { mailInvitation } from "../mail.ts";
import type { Context, Statement } from "../ports.ts";
import { logged } from "./activity.ts";
import { memberPrincipal } from "./identity.ts";
import { administer, openOrganization } from "./organizations.ts";
import { type Account, after, DAY, readEmail, tooMany } from "./people.ts";

export interface Invitation {
  id: string;
  organization: string;
  organizationName: string;
  invitedBy: string;
  email: string;
  /** Null when it is for a single item, which makes nobody a member. */
  role: OrganizationRole | null;
  /** Name of the item. Empty when it is for the organization. */
  about: string;
  returnTo: string;
  byOperator: boolean;
}

async function store(
  ctx: Context,
  by: Account,
  invitation: Pick<Invitation, "organization" | "email" | "role" | "about" | "returnTo">,
  replacing: Statement[] = [],
  id = newId("inv"),
) {
  const { organization, email, role, about, returnTo } = invitation;
  if (await tooMany(ctx, "invite", organization, { each: 200, minutes: 24 * 60 }))
    throw new AccessError("too_many", "This organization invited 200 times today. Try tomorrow.");
  const token = newToken("invite");
  await ctx.ports.db.batch([
    ...replacing,
    sql`INSERT INTO invitations (id, token_hash, organization_id, email, role, about, return_to,
          invited_by, by_operator, created_at, expires_at)
        VALUES (${id}, ${await hashToken(token)}, ${organization}, ${email}, ${role}, ${about},
          ${returnTo}, ${by.id}, ${by.operator ? 1 : 0}, ${ctx.ports.now().toISOString()}, ${after(ctx, 14 * DAY)})`,
    logged(ctx, organization, by.id, "invitation.created", { email, about, role }),
  ]);
  return { id, url: `${ctx.config.appOrigin}/invitations/${token}` };
}

/** To the organization. A new one for the same address replaces the one before. */
export async function inviteMember(
  ctx: Context,
  by: Account,
  organization: string,
  input: { email: string; role: OrganizationRole },
): Promise<{ url: string; emailed: boolean }> {
  const { name } = await administer(ctx, by, organization);
  const email = readEmail(input.email);
  const already = await first(
    ctx.ports.db,
    sql`SELECT 1 AS found FROM memberships m JOIN auth_user p ON p.id = m.person_id
        WHERE m.organization_id = ${organization} AND p.email = ${email}`,
  );
  if (already) throw new AccessError("conflict", `${email} is in this organization already.`);
  const { url } = await store(
    ctx,
    by,
    { organization, email, role: input.role, about: "", returnTo: "" },
    [
      sql`DELETE FROM invitations WHERE organization_id = ${organization} AND email = ${email}
          AND role IS NOT NULL AND accepted_by IS NULL`,
    ],
  );
  const mail = { email, organizationName: name, about: "", url };
  return { url, emailed: await mailInvitation(ctx, by, mail) };
}

/**
 * To one item, by whoever shares it. A colleague is shared with as a colleague, and an outsider who
 * proved their address once keeps the principal they got then. Nobody else is found by an address:
 * that would tell strangers who has an account here.
 */
export async function inviteToItem(
  ctx: Context,
  by: Account,
  input: { organization: string; email: string; about: string; returnTo: string },
): Promise<Invited> {
  const organization = await openOrganization(ctx, by, input.organization);
  const email = readEmail(input.email);
  const colleague = await first<{ id: string; name: string }>(
    ctx.ports.db,
    sql`SELECT p.id, p.name FROM memberships m JOIN auth_user p ON p.id = m.person_id
        WHERE m.organization_id = ${organization.id} AND p.email = ${email}`,
  );
  if (colleague)
    return {
      listed: {
        principal: memberPrincipal(organization.id, colleague.id),
        ...{ kind: "person", name: colleague.name, detail: email, waiting: false },
        organization: organization.id,
      },
      url: null,
    };
  if (!organization.rules.shareOutside)
    throw new AccessError(
      "forbidden",
      `${email} is not in ${organization.name}, which does not allow sharing with people outside it. Ask an admin.`,
    );
  const known = await first<{ id: string; name: string }>(
    ctx.ports.db,
    sql`SELECT i.id, p.name FROM invitations i JOIN auth_user p ON p.id = i.accepted_by
        WHERE i.organization_id = ${organization.id} AND i.email = ${email} AND i.role IS NULL
          AND p.email_verified = 1 ORDER BY i.accepted_at LIMIT 1`,
  );
  if (known)
    return {
      listed: {
        principal: `invite:${known.id}`,
        ...{ kind: "invite", name: known.name, detail: email, waiting: false },
        organization: organization.id,
      },
      url: null,
    };
  // Invited to this item before, and the link was lost or ran out: a new link for the same principal.
  const waiting = await first<{ id: string }>(
    ctx.ports.db,
    sql`SELECT id FROM invitations WHERE organization_id = ${organization.id} AND email = ${email}
        AND role IS NULL AND accepted_by IS NULL AND return_to = ${input.returnTo} LIMIT 1`,
  );
  const about = input.about.replace(/\p{C}/gu, "").trim().slice(0, 200) || "something";
  const { id, url } = await store(
    ctx,
    by,
    { organization: organization.id, email, role: null, about, returnTo: input.returnTo },
    waiting ? [sql`DELETE FROM invitations WHERE id = ${waiting.id} AND accepted_by IS NULL`] : [],
    waiting?.id,
  );
  const mail = { email, organizationName: organization.name, about, url };
  return {
    listed: {
      principal: `invite:${id}`,
      ...{ kind: "invite", name: email, detail: "Invited", waiting: true },
      organization: organization.id,
    },
    url,
    emailed: await mailInvitation(ctx, by, mail),
  };
}

/** What an unused link is for. */
export async function invitationOf(ctx: Context, token: string): Promise<Invitation | null> {
  const row = await first<Omit<Invitation, "byOperator"> & { byOperator: number }>(
    ctx.ports.db,
    sql`SELECT i.id, i.organization_id AS organization, o.name AS "organizationName",
               COALESCE(p.name, '') AS "invitedBy", i.email, i.role, i.about,
               i.return_to AS "returnTo", i.by_operator AS "byOperator"
        FROM invitations i JOIN organizations o ON o.id = i.organization_id
        LEFT JOIN auth_user p ON p.id = i.invited_by
        WHERE i.token_hash = ${await hashToken(token)} AND i.accepted_by IS NULL
          AND i.expires_at > ${ctx.ports.now().toISOString()}`,
  );
  return row && { ...row, byOperator: row.byOperator === 1 };
}

/** Lets the invited person make an account on a server that is not open to everyone. */
export const hasOpenInvitation = async ({ ports }: Context, email: string) =>
  (await first(
    ports.db,
    sql`SELECT 1 AS found FROM invitations
        WHERE email = ${email} AND accepted_by IS NULL AND expires_at > ${ports.now().toISOString()}`,
  )) !== null;

export async function accept(ctx: Context, person: Account, token: string): Promise<Invitation> {
  const gone = () =>
    new AccessError(
      "not_found",
      "This invitation was used, withdrawn or has ended. Ask for a new one.",
    );
  const invitation = await invitationOf(ctx, token);
  if (!invitation) throw gone();
  if (invitation.email !== person.email)
    throw new AccessError(
      "forbidden",
      `This invitation is for ${invitation.email}, and you are signed in as ${person.email}. Sign out and come back with the other account, or ask for a new invitation.`,
    );
  const { id, organization, email, role, about } = invitation;
  const at = ctx.ports.now().toISOString();
  await guarded(
    ctx.ports.db,
    [
      guard(sql`EXISTS (SELECT 1 FROM invitations WHERE id = ${id} AND accepted_by IS NULL)`),
      sql`UPDATE invitations SET accepted_by = ${person.id}, accepted_at = ${at} WHERE id = ${id}`,
      ...(role
        ? [
            sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
                VALUES (${organization}, ${person.id}, ${role}, ${at})
                ON CONFLICT (organization_id, person_id) DO NOTHING`,
            logged(ctx, organization, person.id, "member.joined", { name: person.name, role }),
          ]
        : [logged(ctx, organization, person.id, "invitation.accepted", { email, about })]),
    ],
    gone,
  );
  return invitation;
}

export interface InvitationListed {
  id: string;
  email: string;
  role: OrganizationRole | null;
  about: string;
  invitedBy: string | null;
  acceptedAt: string | null;
  expired: boolean;
}
/** Those still open, and the outsiders who accepted one: they can open what was shared with them. */
export async function invitations(ctx: Context, organization: string): Promise<InvitationListed[]> {
  const rows = await all<Omit<InvitationListed, "expired"> & { expiresAt: string }>(
    ctx.ports.db,
    sql`SELECT i.id, i.email, i.role, i.about, p.name AS "invitedBy", i.accepted_at AS "acceptedAt",
               i.expires_at AS "expiresAt"
        FROM invitations i LEFT JOIN auth_user p ON p.id = i.invited_by
        WHERE i.organization_id = ${organization} AND (i.role IS NULL OR i.accepted_by IS NULL)
        ORDER BY i.created_at DESC, i.id LIMIT 500`,
  );
  const now = ctx.ports.now().toISOString();
  return rows.map(({ expiresAt, ...row }) => ({
    ...row,
    expired: row.acceptedAt === null && expiresAt <= now,
  }));
}

/** Ends what an outsider was given through it, in every project. */
export async function removeInvitation(
  ctx: Context,
  by: Account,
  organization: string,
  id: string,
) {
  await administer(ctx, by, organization);
  const row = await first<{ email: string; about: string }>(
    ctx.ports.db,
    sql`DELETE FROM invitations WHERE id = ${id} AND organization_id = ${organization}
        AND (role IS NULL OR accepted_by IS NULL) RETURNING email, about`,
  );
  if (!row)
    throw new AccessError("not_found", "That invitation is no longer here. Reload the page.");
  await ctx.ports.db.batch([logged(ctx, organization, by.id, "invitation.removed", row)]);
}
