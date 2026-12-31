/** What the pages of one organization show, and what their buttons do. */
import type { OrganizationRole } from "@agent-access/client";
import { Effect } from "effect";
import { latestActions } from "../../directory/actions.ts";
import { recentActivity } from "../../directory/activity.ts";
import { usageReport } from "../../directory/credits.ts";
import { invitations, inviteMember, removeInvitation } from "../../directory/invitations.ts";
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
} from "../../directory/organizations.ts";
import type { Account } from "../../directory/types.ts";
import { Settings } from "../../host.ts";
import { startCheckout } from "../../payments.ts";
import { readAmount } from "./forms.ts";

export const overview = Effect.fn("portal.overview")(function* (person: Account, id: string) {
  const organization = yield* openOrganization(person, id);
  const admin = organization.role === "admin";
  const [people, usage, waiting] = yield* Effect.all(
    [members(id), usageReport(id, admin ? null : person.id), waitingFor(id, admin)],
    { concurrency: 3 },
  );
  return { organization, people, usage, waiting };
});
/** Only admins see who was invited. */
const waitingFor = (id: string, admin: boolean) => (admin ? invitations(id) : Effect.succeed([]));

export const leave = (person: Account, id: string) => removeMember(person, id, person.id);

export const people = Effect.fn("portal.people")(function* (person: Account, id: string) {
  const organization = yield* openOrganization(person, id);
  const [all, invited] = yield* Effect.all(
    [members(id), waitingFor(id, organization.role === "admin")],
    { concurrency: 2 },
  );
  return { organization, all, invited };
});

const readRole = (form: URLSearchParams): OrganizationRole =>
  form.get("role") === "admin" ? "admin" : "member";
const field = (form: URLSearchParams, name: string) => form.get(name) ?? "";

export const invite = Effect.fn("portal.invite")(function* (
  person: Account,
  id: string,
  form: URLSearchParams,
) {
  const email = field(form, "email");
  const { url, emailed } = yield* inviteMember(person, id, { email, role: readRole(form) });
  return { url, emailed, email, organization: yield* openOrganization(person, id) };
});
export const changeRole = (person: Account, id: string, form: URLSearchParams) =>
  setRole(person, id, field(form, "person"), readRole(form));
/** Whether they removed themselves. */
export const remove = (person: Account, id: string, form: URLSearchParams) =>
  Effect.as(removeMember(person, id, field(form, "person")), field(form, "person") === person.id);
export const withdraw = (person: Account, id: string, form: URLSearchParams) =>
  removeInvitation(person, id, field(form, "id"));

export const groupsOf = Effect.fn("portal.groups")(function* (person: Account, id: string) {
  const organization = yield* openOrganization(person, id);
  const [all, everybody] = yield* Effect.all([groups(id), members(id)], { concurrency: 2 });
  const within = yield* Effect.forEach(all, (group) => groupMembers(group.id), { concurrency: 8 });
  return { organization, all, everybody, within };
});
export const newGroup = (person: Account, id: string, form: URLSearchParams) =>
  createGroup(person, id, field(form, "name"));
export const deleteGroup = (person: Account, id: string, form: URLSearchParams) =>
  removeGroup(person, id, field(form, "group"));
export const putIn = (person: Account, id: string, form: URLSearchParams) =>
  putInGroup(person, id, field(form, "group"), field(form, "person"));
export const takeOut = (person: Account, id: string, form: URLSearchParams) =>
  takeOutOfGroup(person, id, field(form, "group"), field(form, "person"));

export const usage = Effect.fn("portal.usage")(function* (person: Account, id: string) {
  const organization = yield* openOrganization(person, id);
  const admin = organization.role === "admin";
  const report = yield* usageReport(id, admin ? null : person.id);
  const { payments } = yield* Settings;
  const packs = admin && organization.credits !== null ? (payments?.packs ?? []) : [];
  return { organization, report, packs };
});
/** The address of the page where they pay. */
export const buy = (person: Account, id: string, form: URLSearchParams) =>
  startCheckout(person, id, field(form, "pack"));

export const settings = administer;
export const changeName = (person: Account, id: string, form: URLSearchParams) =>
  rename(person, id, field(form, "name"));
export const changeRules = (person: Account, id: string, form: URLSearchParams) =>
  setRules(person, id, {
    shareOutside: form.has("outside"),
    sharePublicly: form.has("public"),
  });
export const changeLimit = (person: Account, id: string, form: URLSearchParams) =>
  setMemberLimit(person, id, readAmount(form.get("limit")));

export const activity = Effect.fn("portal.activity")(function* (person: Account, id: string) {
  const organization = yield* administer(person, id);
  return { organization, entries: yield* recentActivity(id) };
});

export const agentActions = Effect.fn("portal.agentActions")(function* (
  person: Account,
  id: string,
  trouble: boolean,
) {
  const organization = yield* administer(person, id);
  return { organization, trouble, actions: yield* latestActions(id, { trouble }) };
});
