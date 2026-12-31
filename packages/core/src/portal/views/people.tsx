/** Who is in an organization, and who was invited. */
import type { OrganizationRole } from "@agent-access/client";
import type { InvitationListed, Member, OrganizationOpened } from "../../directory/types.ts";
import { Field } from "./layout.tsx";
import { Act, insideOf, once, show, Table, Tag, type Visit, When } from "./shared.tsx";

const RoleChoice = ({ id, value }: { id: string; value?: OrganizationRole }) => (
  <select class="short" id={id} name="role" aria-label="Role">
    <option value="member" selected={value === "member"}>
      Member
    </option>
    <option value="admin" selected={value === "admin"}>
      Admin
    </option>
  </select>
);

export function peoplePage(
  visit: Visit,
  page: {
    organization: OrganizationOpened;
    all: Member[];
    invited: InvitationListed[];
  },
) {
  const { organization, all, invited } = page;
  const admin = organization.role === "admin";
  const waiting = invited.filter((row) => row.role !== null);
  const guests = invited.filter((row) => row.role === null);
  return show(visit, {
    title: "People",
    place: "people",
    inside: insideOf(organization),
    children: (
      <>
        {admin && (
          <section aria-labelledby="invite">
            <h2 id="invite">Invite someone</h2>
            <form method="post" class="row">
              <Field label="Email" name="email" type="email" autocomplete="off" required />
              <RoleChoice id="invite-role" />
              <button type="submit" name="do" value="invite" class="main">
                Create invitation
              </button>
            </form>
          </section>
        )}
        <section aria-labelledby="members">
          <h2 id="members">Members</h2>
          <Table head={["Name", "Role", "Joined", ...(admin ? [""] : [])]}>
            {all.map((member) => (
              <tr>
                <th scope="row">
                  {member.name}
                  <small>
                    {member.email}
                    {!member.confirmed && " (address not confirmed)"}
                  </small>
                </th>
                <td>
                  <Tag>{member.role === "admin" ? "Admin" : "Member"}</Tag>
                </td>
                <td>
                  <When at={member.joinedAt} />
                </td>
                {admin && (
                  <td class="do">
                    <div class="row middle">
                      <Act
                        action="role"
                        values={{
                          person: member.id,
                          role: member.role === "admin" ? "member" : "admin",
                        }}
                        look="text"
                        label={`Make ${member.name} ${member.role === "admin" ? "a member" : "an admin"}`}
                      >
                        {member.role === "admin" ? "Make member" : "Make admin"}
                      </Act>
                      <Act
                        action="remove"
                        values={{ person: member.id }}
                        look="text"
                        label={`Remove ${member.name}`}
                        confirm={`Remove ${member.name}? Everything that was shared with them here is closed to them, and their agents stop working for ${organization.name}.`}
                      >
                        Remove
                      </Act>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </Table>
        </section>
        {admin && waiting.length > 0 && (
          <section aria-labelledby="invited">
            <h2 id="invited">Invited</h2>
            <Invitations rows={waiting} />
          </section>
        )}
        {admin && guests.length > 0 && (
          <section aria-labelledby="guests">
            <h2 id="guests">From outside</h2>
            <p>
              They are not members. They can open only what a member shared with them. Removing one
              closes it to them everywhere.
            </p>
            <Invitations rows={guests} />
          </section>
        )}
      </>
    ),
  });
}

const Invitations = ({ rows }: { rows: InvitationListed[] }) => (
  <Table head={["Address", "For", "Invited by", "State", ""]}>
    {rows.map((row) => (
      <tr>
        <th scope="row">{row.email}</th>
        <td>{row.role ? (row.role === "admin" ? "Admin" : "Member") : row.about}</td>
        <td>{row.invitedBy ?? "Removed"}</td>
        <td>
          <Tag kind="outside">
            {row.acceptedAt ? "Accepted" : row.expired ? "Link has ended" : "Waiting"}
          </Tag>
        </td>
        <td class="do">
          <Act
            action="withdraw"
            values={{ id: row.id }}
            look="text"
            label={`Remove the invitation of ${row.email}`}
          >
            Remove
          </Act>
        </td>
      </tr>
    ))}
  </Table>
);

export const invitedPage = (
  visit: Visit,
  {
    organization,
    email,
    url,
    emailed,
  }: {
    organization: OrganizationOpened;
    email: string;
    url: string;
    emailed: boolean;
  },
) =>
  once(visit, {
    title: "Invitation created",
    place: "people",
    inside: insideOf(organization),
    copies: [["Link", url]],
    children: (
      <p>
        {emailed ? (
          <>
            We sent this to <strong>{email}</strong>.
          </>
        ) : (
          <>
            Send this to <strong>{email}</strong> yourself.
          </>
        )}{" "}
        It works once, for 14 days, and only for that address.
      </p>
    ),
  });
