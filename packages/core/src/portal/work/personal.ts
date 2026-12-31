/** What everybody has: the start page, the agents they connected, their account. */
import { Effect } from "effect";
import { allow, connectionsOf, createKey, removeConnection } from "../../directory/connections.ts";
import {
  createOrganization,
  mayCreateOrganizations,
  organizationsOf,
} from "../../directory/organizations.ts";
import { changePassword, signOutEverywhere } from "../../directory/people.ts";
import { productChoices } from "../../directory/products.ts";
import { projects } from "../../directory/projects.ts";
import { chosenProducts } from "../../directory/rules.ts";
import type { Account } from "../../directory/types.ts";
import { refused } from "../../errors.ts";
import { Settings } from "../../host.ts";

export const home = Effect.fn("portal.home")(function* (person: Account) {
  const [mine, connected] = yield* Effect.all([organizationsOf(person.id), projects()], {
    concurrency: 2,
  });
  return { mine, connected, may: yield* mayCreateOrganizations(person) };
});
export const newOrganization = (person: Account, form: URLSearchParams) =>
  createOrganization(person, form.get("name") ?? "");

export const agents = Effect.fn("portal.agents")(function* (person: Account) {
  const [connections, mine, all] = yield* Effect.all(
    [connectionsOf(person.id), organizationsOf(person.id), projects()],
    { concurrency: 3 },
  );
  return { connections, mine, all };
});
export const removeAgent = (person: Account, form: URLSearchParams) =>
  removeConnection(person, form.get("id") ?? "");
export const newKey = Effect.fn("portal.newKey")(function* (
  person: Account,
  form: URLSearchParams,
) {
  const project = (yield* projects()).find(({ id }) => id === form.get("project"));
  if (!project?.resource) return yield* refused("invalid", "Choose what the key is for.");
  // Kit does what somebody chose on the consent page, and a key has no such choice.
  if (project.kind === "gateway")
    return yield* refused(
      "invalid",
      `${project.name} needs somebody to choose products in a browser. Make a key for each product instead.`,
    );
  const key = yield* createKey(person, {
    project,
    organization: form.get("organization") || null,
    scopes: form.getAll("scope"),
    name: form.get("name") ?? "",
  });
  return { key, address: project.resource };
});

/** Which project asks, for which other one, and where the person goes afterwards. */
const readAsked = Effect.fnUntraced(function* (query: URLSearchParams) {
  const all = yield* projects();
  const asked = (name: string) => query.get(name) ?? "";
  const from = all.find(({ id }) => id === asked("project"));
  const to = all.find(({ resource }) => resource === asked("resource"));
  const back = URL.canParse(asked("return")) ? new URL(asked("return")) : null;
  // Anyone can write this link, so it leads nowhere but to the project that it names.
  if (!from || !to || from === to || back?.origin !== new URL(from.url).origin)
    return yield* refused(
      "invalid",
      "This link is not complete. Go back and try again from there.",
    );
  return { from, to, back };
});
export const askedToAllow = Effect.fn("portal.askedToAllow")(function* (
  person: Account,
  query: URLSearchParams,
) {
  const asked = yield* readAsked(query);
  const organizations = yield* organizationsOf(person.id);
  const products =
    asked.to.kind === "gateway" ? yield* productChoices(person.id, organizations) : undefined;
  return { ...asked, organizations, products };
});
/** The address of the project that asked. */
export const allowProject = Effect.fn("portal.allowProject")(function* (
  person: Account,
  query: URLSearchParams,
  form: URLSearchParams,
) {
  const { from, to, back } = yield* readAsked(query);
  yield* allow(person, from, {
    ...{ project: to, stays: true },
    ...(to.kind === "gateway" && { targets: chosenProducts(form) }),
    organization: form.get("organization") || null,
    scopes: form.getAll("scope"),
  });
  return back.href;
});

/** Whether people have a password here. */
export const account = Effect.map(Settings, ({ providers }) => ({
  passwords: providers.length === 0,
}));
export const newPassword = Effect.fn("portal.newPassword")(function* (
  person: Account,
  form: URLSearchParams,
) {
  yield* changePassword(person, form.get("current") ?? "", form.get("password") ?? "");
  yield* signOutEverywhere(person.id);
});
export const signOut = (person: Account) => signOutEverywhere(person.id);
