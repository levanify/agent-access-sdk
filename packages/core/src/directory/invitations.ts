/**
 * Invitations to an organization, and to single items from outside it. The link is emailed where there
 * is a mail server, and always shown to whoever invites, who can pass it on. It works once, for the
 * address it was made for.
 */

import type { Invited, OrganizationRole } from "@agent-access/client";
import { Effect } from "effect";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime, Settings } from "../host.ts";
import { mailInvitation } from "../mail.ts";
import type { Statement } from "../ports.ts";
import { hashToken, newId, newToken } from "../tokens.ts";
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

const store = Effect.fnUntraced(function* (
  by: Account,
  invitation: Pick<Invitation, "organization" | "email" | "role" | "about" | "returnTo">,
  replacing: Statement[] = [],
  waiting?: string,
) {
  const { organization, email, role, about, returnTo } = invitation;
  if (yield* tooMany("invite", organization, { each: 200, minutes: 24 * 60 }))
    return yield* refused("too_many", "This organization invited 200 times today. Try tomorrow.");
  const id = waiting ?? (yield* newId("inv"));
  const token = yield* newToken("invite");
  yield* batch([
    ...replacing,
    sql`INSERT INTO invitations (id, token_hash, organization_id, email, role, about, return_to,
          invited_by, by_operator, created_at, expires_at)
        VALUES (${id}, ${yield* hashToken(token)}, ${organization}, ${email}, ${role}, ${about},
          ${returnTo}, ${by.id}, ${by.operator ? 1 : 0}, ${(yield* currentTime).toISOString()}, ${yield* after(14 * DAY)})`,
    yield* logged(organization, by.id, "invitation.created", { email, about, role }),
  ]);
  return { id, url: `${(yield* Settings).appOrigin}/invitations/${token}` };
});

/** To the organization. A new one for the same address replaces the one before. */
export const inviteMember = Effect.fn("invitations.inviteMember")(function* (
  by: Account,
  organization: string,
  input: { email: string; role: OrganizationRole },
) {
  const { name } = yield* administer(by, organization);
  const email = yield* readEmail(input.email);
  const already = yield* first(
    sql`SELECT 1 AS found FROM memberships m JOIN auth_user p ON p.id = m.person_id
        WHERE m.organization_id = ${organization} AND p.email = ${email}`,
  );
  if (already) return yield* refused("conflict", `${email} is in this organization already.`);
  const { url } = yield* store(
    by,
    { organization, email, role: input.role, about: "", returnTo: "" },
    [
      sql`DELETE FROM invitations WHERE organization_id = ${organization} AND email = ${email}
          AND role IS NOT NULL AND accepted_by IS NULL`,
    ],
  );
  const mail = { email, organizationName: name, about: "", url };
  return { url, emailed: yield* mailInvitation(by, mail) };
});

/**
 * To one item, by whoever shares it. A colleague is shared with as a colleague, and an outsider who
 * proved their address once keeps the principal they got then. Nobody else is found by an address:
 * that would tell strangers who has an account here.
 */
export const inviteToItem = Effect.fn("invitations.inviteToItem")(function* (
  by: Account,
  input: { organization: string; email: string; about: string; returnTo: string },
) {
  const organization = yield* openOrganization(by, input.organization);
  const email = yield* readEmail(input.email);
  const colleague = yield* first<{ id: string; name: string }>(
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
    } satisfies Invited;
  if (!organization.rules.shareOutside)
    return yield* refused(
      "forbidden",
      `${email} is not in ${organization.name}, which does not allow sharing with people outside it. Ask an admin.`,
    );
  const known = yield* first<{ id: string; name: string }>(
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
    } satisfies Invited;
  // Invited to this item before, and the link was lost or ran out: a new link for the same principal.
  const waiting = yield* first<{ id: string }>(
    sql`SELECT id FROM invitations WHERE organization_id = ${organization.id} AND email = ${email}
        AND role IS NULL AND accepted_by IS NULL AND return_to = ${input.returnTo} LIMIT 1`,
  );
  const about = input.about.replace(/\p{C}/gu, "").trim().slice(0, 200) || "something";
  const { id, url } = yield* store(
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
    emailed: yield* mailInvitation(by, mail),
  } satisfies Invited;
});

/** What an unused link is for. */
export const invitationOf = Effect.fn("invitations.invitationOf")(function* (token: string) {
  const row = yield* first<Omit<Invitation, "byOperator"> & { byOperator: number }>(
    sql`SELECT i.id, i.organization_id AS organization, o.name AS "organizationName",
               COALESCE(p.name, '') AS "invitedBy", i.email, i.role, i.about,
               i.return_to AS "returnTo", i.by_operator AS "byOperator"
        FROM invitations i JOIN organizations o ON o.id = i.organization_id
        LEFT JOIN auth_user p ON p.id = i.invited_by
        WHERE i.token_hash = ${yield* hashToken(token)} AND i.accepted_by IS NULL
          AND i.expires_at > ${(yield* currentTime).toISOString()}`,
  );
  return row && { ...row, byOperator: row.byOperator === 1 };
});

/** Lets the invited person make an account on a server that is not open to everyone. */
export const hasOpenInvitation = Effect.fn("invitations.hasOpenInvitation")(function* (
  email: string,
) {
  return (
    (yield* first(
      sql`SELECT 1 AS found FROM invitations
        WHERE email = ${email} AND accepted_by IS NULL AND expires_at > ${(yield* currentTime).toISOString()}`,
    )) !== null
  );
});

export const accept = Effect.fn("invitations.accept")(function* (person: Account, token: string) {
  const gone = () =>
    refused("not_found", "This invitation was used, withdrawn or has ended. Ask for a new one.");
  const invitation = yield* invitationOf(token);
  if (!invitation) return yield* gone();
  if (invitation.email !== person.email)
    return yield* refused(
      "forbidden",
      `This invitation is for ${invitation.email}, and you are signed in as ${person.email}. Sign out and come back with the other account, or ask for a new invitation.`,
    );
  const { id, organization, email, role, about } = invitation;
  const at = (yield* currentTime).toISOString();
  yield* guarded(
    [
      guard(sql`EXISTS (SELECT 1 FROM invitations WHERE id = ${id} AND accepted_by IS NULL)`),
      sql`UPDATE invitations SET accepted_by = ${person.id}, accepted_at = ${at} WHERE id = ${id}`,
      ...(role
        ? [
            sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
                VALUES (${organization}, ${person.id}, ${role}, ${at})
                ON CONFLICT (organization_id, person_id) DO NOTHING`,
            yield* logged(organization, person.id, "member.joined", { name: person.name, role }),
          ]
        : [yield* logged(organization, person.id, "invitation.accepted", { email, about })]),
    ],
    gone,
  );
  return invitation;
});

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
export const invitations = Effect.fn("invitations.invitations")(function* (organization: string) {
  const rows = yield* all<Omit<InvitationListed, "expired"> & { expiresAt: string }>(
    sql`SELECT i.id, i.email, i.role, i.about, p.name AS "invitedBy", i.accepted_at AS "acceptedAt",
               i.expires_at AS "expiresAt"
        FROM invitations i LEFT JOIN auth_user p ON p.id = i.invited_by
        WHERE i.organization_id = ${organization} AND (i.role IS NULL OR i.accepted_by IS NULL)
        ORDER BY i.created_at DESC, i.id LIMIT 500`,
  );
  const now = (yield* currentTime).toISOString();
  return rows.map(({ expiresAt, ...row }) => ({
    ...row,
    expired: row.acceptedAt === null && expiresAt <= now,
  }));
});

/** Ends what an outsider was given through it, in every project. */
export const removeInvitation = Effect.fn("invitations.removeInvitation")(function* (
  by: Account,
  organization: string,
  id: string,
) {
  yield* administer(by, organization);
  const row = yield* first<{ email: string; about: string }>(
    sql`DELETE FROM invitations WHERE id = ${id} AND organization_id = ${organization}
        AND (role IS NULL OR accepted_by IS NULL) RETURNING email, about`,
  );
  if (!row)
    return yield* refused("not_found", "That invitation is no longer here. Reload the page.");
  yield* batch([yield* logged(organization, by.id, "invitation.removed", row)]);
});
