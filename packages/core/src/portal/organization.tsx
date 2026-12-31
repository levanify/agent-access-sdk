/** The pages of one organization. Members see most of them, and only admins can change anything. */

import type { OrganizationRole } from "@agent-access/client";
import type { Child } from "@agent-kit/product/html/jsx-runtime";
import { redirect } from "../auth/request.ts";
import { decimals } from "../currency.ts";
import { recentActivity } from "../directory/activity.ts";
import { usageReport } from "../directory/credits.ts";
import { invitations, inviteMember, removeInvitation } from "../directory/invitations.ts";
import {
  administer,
  createGroup,
  groupMembers,
  groups,
  members,
  openOrganization,
  putInGroup,
  removeGroup,
  removeMember,
  rename,
  setMemberLimit,
  setRole,
  setRules,
  takeOutOfGroup,
} from "../directory/organizations.ts";
import type { ActivityEntry, InvitationListed, UsageLine } from "../directory/types.ts";
import { CHECKOUT, packKey, startCheckout } from "../payments.ts";
import type { Pack } from "../ports.ts";
import { ask } from "../promises.ts";
import { actionsPage } from "./actions.tsx";
import { Field, type OrganizationPlace, organizationPath } from "./layout.tsx";
import { productsPage } from "./products.tsx";
import {
  Act,
  amount,
  done,
  insideOf,
  once,
  type PortalPage,
  readAmount,
  show,
  Table,
  When,
} from "./shared.tsx";

const Tag = ({ kind, children }: { kind?: "outside" | "square"; children: Child }) => (
  <span class={`tag ${kind ?? ""}`}>{children}</span>
);

function overview(id: string): PortalPage {
  return {
    async view(visit) {
      const { ctx, person } = visit;
      const organization = await ask(ctx, openOrganization(person, id));
      const admin = organization.role === "admin";
      const [people, usage, waiting] = await Promise.all([
        ask(ctx, members(id)),
        ask(ctx, usageReport(id, admin ? null : person.id)),
        admin ? ask(ctx, invitations(id)) : [],
      ]);
      const { credits, memberLimit, rules } = organization;
      const outside = waiting.filter((row) => row.role === null && row.acceptedAt).length;
      return show(visit, {
        title: "Overview",
        heading: organization.name,
        place: "overview",
        inside: insideOf(organization),
        children: (
          <>
            <dl class="figures">
              <div>
                <dt>Credits left</dt>
                <dd>
                  {credits === null ? "No limit" : amount(credits)}
                  {credits !== null && credits <= 0 && (
                    <small class="failed">Agents cannot start new work.</small>
                  )}
                </dd>
              </div>
              <div>
                <dt>{admin ? "Used this month" : "You used this month"}</dt>
                <dd>
                  {amount(usage.total)}
                  {memberLimit !== null && (
                    <small>
                      {admin ? "Each person" : "You"} can use {amount(memberLimit)}
                    </small>
                  )}
                </dd>
              </div>
              <div>
                <dt>People</dt>
                <dd>
                  {people.length}
                  {outside > 0 && <small>and {outside} from outside</small>}
                </dd>
              </div>
            </dl>
            <section aria-labelledby="sharing">
              <h2 id="sharing">Sharing</h2>
              <p>
                {rules.shareOutside
                  ? "Members can invite people from outside to single items."
                  : "Members can share only with each other."}{" "}
                {rules.sharePublicly
                  ? "They can open an item to everyone on the internet."
                  : "Nothing can be opened to everyone on the internet."}{" "}
                {admin && <a href={organizationPath(id, "settings")}>Change this</a>}
              </p>
            </section>
            <section aria-labelledby="leave">
              <h2 id="leave">Leave</h2>
              <p>What was shared with you as a colleague is closed to you.</p>
              <Act
                action="leave"
                look="danger"
                confirm={`Leave ${organization.name}? Only an admin can let you back in.`}
              >
                Leave this organization
              </Act>
            </section>
          </>
        ),
      });
    },
    actions: {
      async leave(visit) {
        await ask(visit.ctx, removeMember(visit.person, id, visit.person.id));
        return done(visit, "left", "/");
      },
    },
  };
}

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
const readRole = (form: URLSearchParams): OrganizationRole =>
  form.get("role") === "admin" ? "admin" : "member";

function people(id: string): PortalPage {
  return {
    async view(visit) {
      const { ctx, person } = visit;
      const organization = await ask(ctx, openOrganization(person, id));
      const admin = organization.role === "admin";
      const [all, invited] = await Promise.all([
        ask(ctx, members(id)),
        admin ? ask(ctx, invitations(id)) : [],
      ]);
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
                  They are not members. They can open only what a member shared with them. Removing
                  one closes it to them everywhere.
                </p>
                <Invitations rows={guests} />
              </section>
            )}
          </>
        ),
      });
    },
    actions: {
      async invite(visit, form) {
        const { ctx, person } = visit;
        const email = form.get("email") ?? "";
        const { url, emailed } = await ask(
          ctx,
          inviteMember(person, id, {
            email,
            role: readRole(form),
          }),
        );
        return once(visit, {
          title: "Invitation created",
          place: "people",
          inside: insideOf(await ask(ctx, openOrganization(person, id))),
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
      },
      async role(visit, form) {
        await ask(visit.ctx, setRole(visit.person, id, form.get("person") ?? "", readRole(form)));
        return done(visit, "saved");
      },
      async remove(visit, form) {
        const target = form.get("person") ?? "";
        await ask(visit.ctx, removeMember(visit.person, id, target));
        return done(visit, "removed", target === visit.person.id ? "/" : undefined);
      },
      async withdraw(visit, form) {
        await ask(visit.ctx, removeInvitation(visit.person, id, form.get("id") ?? ""));
        return done(visit, "removed");
      },
    },
  };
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

function groupsPage(id: string): PortalPage {
  return {
    async view(visit) {
      const { ctx, person } = visit;
      const organization = await ask(ctx, openOrganization(person, id));
      const admin = organization.role === "admin";
      const [all, everybody] = await Promise.all([
        await ask(ctx, groups(id)),
        ask(ctx, members(id)),
      ]);
      const within = await Promise.all(all.map((group) => ask(ctx, groupMembers(group.id))));
      return show(visit, {
        title: "Groups",
        place: "groups",
        inside: insideOf(organization),
        children: (
          <>
            <p>
              Share with a group, and whoever is in it can open the item, also people who join
              later.
            </p>
            {admin && (
              <form method="post" class="row">
                <Field label="New group" name="name" maxlength={60} required />
                <button type="submit" name="do" value="create" class={all.length ? "" : "main"}>
                  Create
                </button>
              </form>
            )}
            {all.length === 0 && <p class="empty">No groups yet.</p>}
            {all.map((group, index) => {
              const ids = new Set(within[index]);
              const inIt = everybody.filter((member) => ids.has(member.id));
              const others = everybody.filter((member) => !ids.has(member.id));
              return (
                <section aria-labelledby={group.id}>
                  <div class="row middle between">
                    <h2 id={group.id}>{group.name}</h2>
                    {admin && (
                      <Act
                        action="delete"
                        values={{ group: group.id }}
                        look="text"
                        label={`Delete ${group.name}`}
                        confirm={`Delete ${group.name}? Everything shared with this group is closed to the people in it.`}
                      >
                        Delete group
                      </Act>
                    )}
                  </div>
                  {inIt.length > 0 ? (
                    <Table head={["Name", ...(admin ? [""] : [])]}>
                      {inIt.map((member) => (
                        <tr>
                          <th scope="row">
                            {member.name}
                            <small>{member.email}</small>
                          </th>
                          {admin && (
                            <td class="do">
                              <Act
                                action="take-out"
                                values={{ group: group.id, person: member.id }}
                                look="text"
                                label={`Take ${member.name} out of ${group.name}`}
                              >
                                Take out
                              </Act>
                            </td>
                          )}
                        </tr>
                      ))}
                    </Table>
                  ) : (
                    <p class="empty">Nobody is in this group yet.</p>
                  )}
                  {admin && others.length > 0 && (
                    <form method="post" class="row">
                      <input type="hidden" name="group" value={group.id} />
                      <div class="field">
                        <label for={`add-${group.id}`}>Add someone</label>
                        <select id={`add-${group.id}`} name="person">
                          {others.map((member) => (
                            <option value={member.id}>
                              {member.name} ({member.email})
                            </option>
                          ))}
                        </select>
                      </div>
                      <button type="submit" name="do" value="put-in">
                        Add
                      </button>
                    </form>
                  )}
                </section>
              );
            })}
          </>
        ),
      });
    },
    actions: {
      async create(visit, form) {
        await ask(visit.ctx, createGroup(visit.person, id, form.get("name") ?? ""));
        return done(visit, "created");
      },
      async delete(visit, form) {
        await ask(visit.ctx, removeGroup(visit.person, id, form.get("group") ?? ""));
        return done(visit, "removed");
      },
      async "put-in"(visit, form) {
        const [group, target] = [form.get("group") ?? "", form.get("person") ?? ""];
        await ask(visit.ctx, putInGroup(visit.person, id, group, target));
        return done(visit, "saved");
      },
      async "take-out"(visit, form) {
        const [group, target] = [form.get("group") ?? "", form.get("person") ?? ""];
        await ask(visit.ctx, takeOutOfGroup(visit.person, id, group, target));
        return done(visit, "removed");
      },
    },
  };
}

function Lines({ title, rows }: { title: string; rows: UsageLine[] }) {
  const most = Math.max(...rows.map((row) => row.credits), 0);
  return (
    <Table head={[title, "", { number: "Times" }, { number: "Credits" }]}>
      {rows.map((row) => (
        <tr>
          <th scope="row">{row.name}</th>
          <td>
            <div class="bar">
              <svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
                <rect width={most ? (row.credits / most) * 100 : 0} height="1" />
              </svg>
            </div>
          </td>
          <td class="number">{row.times}</td>
          <td class="number">{amount(row.credits)}</td>
        </tr>
      ))}
    </Table>
  );
}

function usagePage(id: string): PortalPage {
  return {
    async view(visit) {
      const { ctx, person } = visit;
      const organization = await ask(ctx, openOrganization(person, id));
      const admin = organization.role === "admin";
      const report = await ask(ctx, usageReport(id, admin ? null : person.id));
      const packs =
        admin && organization.credits !== null ? (ctx.config.payments?.packs ?? []) : [];
      return show(visit, {
        ...(packs.length > 0 && { formsLeadTo: CHECKOUT }),
        title: "Usage",
        place: "usage",
        inside: insideOf(organization),
        children: (
          <>
            <p>
              {admin ? "Everybody" : "You"} used <strong>{amount(report.total)}</strong> credits
              since the start of the month.
              {organization.credits !== null && ` ${amount(organization.credits)} are left.`}
            </p>
            {packs.length > 0 && (
              <section aria-labelledby="buy">
                <h2 id="buy">Buy credits</h2>
                <p>
                  You pay on a page of Stripe. Your organization can use them as soon as it is paid.
                </p>
                <div class="row">
                  {packs.map((pack) => (
                    <Act action="buy" values={{ pack: packKey(pack) }}>
                      {amount(pack.credits)} for {money(pack)}
                    </Act>
                  ))}
                </div>
              </section>
            )}
            {report.byProject.length > 0 && <Lines title="Project" rows={report.byProject} />}
            {admin && report.byPerson.length > 0 && <Lines title="Person" rows={report.byPerson} />}
            <section aria-labelledby="latest">
              <h2 id="latest">Latest</h2>
              {report.recent.length > 0 ? (
                <Table head={["When", "Who", "What", { number: "Credits" }]}>
                  {report.recent.map((row) => (
                    <tr>
                      <td>
                        <When at={row.at} exact />
                      </td>
                      <td>{row.person}</td>
                      <td>
                        {row.what}
                        <small>{row.project}</small>
                      </td>
                      <td class="number">
                        {amount(row.credits)}
                        {row.open && <small>reserved</small>}
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <p class="empty">Nothing yet. Work that agents do appears here.</p>
              )}
            </section>
          </>
        ),
      });
    },
    actions: {
      buy: async ({ ctx, person }, form) =>
        redirect(await ask(ctx, startCheckout(person, id, form.get("pack") ?? ""))),
    },
  };
}

const money = ({ price, currency }: Pack) => {
  const digits = decimals(currency) ?? 2;
  return new Intl.NumberFormat("en", {
    ...{ style: "currency", currency },
    ...{ minimumFractionDigits: digits, maximumFractionDigits: digits },
  }).format(price / 10 ** digits);
};

function settings(id: string): PortalPage {
  return {
    async view(visit) {
      const organization = await ask(visit.ctx, administer(visit.person, id));
      const { rules, memberLimit } = organization;
      return show(visit, {
        title: "Settings",
        place: "settings",
        inside: insideOf(organization),
        children: (
          <>
            <section aria-label="Name">
              <form method="post" class="row">
                <Field
                  label="Name"
                  name="name"
                  value={organization.name}
                  maxlength={100}
                  required
                />
                <button type="submit" name="do" value="rename">
                  Save name
                </button>
              </form>
            </section>
            <section aria-labelledby="sharing">
              <h2 id="sharing">Sharing</h2>
              <form method="post" class="stack">
                <div>
                  <label class="choice">
                    <input type="checkbox" name="outside" checked={rules.shareOutside} />
                    <span>
                      People from outside
                      <small>
                        Members may invite them to single items. They never become members.
                      </small>
                    </span>
                  </label>
                  <label class="choice">
                    <input type="checkbox" name="public" checked={rules.sharePublicly} />
                    <span>
                      Everyone on the internet
                      <small>Members may open an item to people who are not signed in.</small>
                    </span>
                  </label>
                </div>
                <p class="quiet">
                  Turning one off also closes what is shared that way now, within a minute.
                </p>
                <button type="submit" name="do" value="rules">
                  Save sharing
                </button>
              </form>
            </section>
            <section aria-labelledby="limit-title">
              <h2 id="limit-title">Spending</h2>
              <form method="post" class="row">
                <Field
                  label="Most credits for each person in a month, or empty for no limit"
                  name="limit"
                  inputmode="decimal"
                  value={memberLimit ?? ""}
                />
                <button type="submit" name="do" value="limit">
                  Save limit
                </button>
              </form>
            </section>
          </>
        ),
      });
    },
    actions: {
      async rename(visit, form) {
        await ask(visit.ctx, rename(visit.person, id, form.get("name") ?? ""));
        return done(visit, "saved");
      },
      async rules(visit, form) {
        const rules = { shareOutside: form.has("outside"), sharePublicly: form.has("public") };
        await ask(visit.ctx, setRules(visit.person, id, rules));
        return done(visit, "saved");
      },
      async limit(visit, form) {
        await ask(visit.ctx, setMemberLimit(visit.person, id, readAmount(form.get("limit"))));
        return done(visit, "saved");
      },
    },
  };
}

function sentence({ action, detail }: ActivityEntry): string {
  switch (action) {
    case "organization.created":
      return "Created the organization";
    case "organization.renamed":
      return `Renamed it to ${detail.name}`;
    case "rules.changed":
      return `Set sharing: outside ${detail.shareOutside ? "on" : "off"}, public ${detail.sharePublicly ? "on" : "off"}`;
    case "limit.changed":
      return detail.credits === null
        ? "Removed the limit for each person"
        : `Limited each person to ${amount(detail.credits)} credits a month`;
    case "member.joined":
      return `${detail.name} joined as ${detail.role}`;
    case "member.removed":
      return `${detail.name} left or was removed`;
    case "member.role":
      return `Made ${detail.name} ${detail.role === "admin" ? "an admin" : "a member"}`;
    case "group.created":
      return `Created the group ${detail.group}`;
    case "group.removed":
      return `Deleted the group ${detail.group}`;
    case "group.joined":
      return `Added ${detail.name} to ${detail.group}`;
    case "group.left":
      return `Took ${detail.name} out of ${detail.group}`;
    case "invitation.created":
      return `Invited ${detail.email} ${detail.role ? `as ${detail.role}` : `to ${detail.about}`}`;
    case "invitation.accepted":
      return `${detail.email} accepted the invitation to ${detail.about}`;
    case "invitation.removed":
      return `Removed the invitation of ${detail.email}`;
    case "credits.added":
      return `Added ${amount(detail.credits)} credits: ${detail.note}`;
    case "product.permitted":
      return `Let ${detail.who} use ${detail.product} through Agent Kit: ${detail.scopes.join(", ")}`;
    case "product.ended":
      return `Ended ${detail.product} through Agent Kit for ${detail.who}`;
    case "agent.connected":
      return `Connected ${detail.agent} to ${detail.project}`;
    case "agent.removed":
      return `Removed ${detail.agent} from ${detail.project}`;
  }
}

function activity(id: string): PortalPage {
  return {
    async view(visit) {
      const organization = await ask(visit.ctx, administer(visit.person, id));
      const entries = await ask(visit.ctx, recentActivity(id));
      return show(visit, {
        title: "Activity",
        place: "activity",
        inside: insideOf(organization),
        children: (
          <Table head={["When", "Who", "What"]}>
            {entries.map((entry) => (
              <tr>
                <td>
                  <When at={entry.at} exact />
                </td>
                <td>{entry.by ?? "This server"}</td>
                <td>{sentence(entry)}</td>
              </tr>
            ))}
          </Table>
        ),
      });
    },
  };
}

export const organizationPages: Record<OrganizationPlace, (id: string) => PortalPage> = {
  overview,
  people,
  groups: groupsPage,
  usage: usagePage,
  settings,
  products: productsPage,
  actions: actionsPage,
  activity,
};
