/** For whoever runs this server: every organization and person, and the connected projects. */
import { Effect } from "effect";
import { addCredits, setUnlimited } from "../../directory/credits.ts";
import { everyOrganization } from "../../directory/organizations.ts";
import { createSignInLink, everyPerson, removePerson } from "../../directory/people.ts";
import { setStandard } from "../../directory/products.ts";
import { disconnectProject, projects as everyProject } from "../../directory/projects.ts";
import type { Account } from "../../directory/types.ts";
import { refused } from "../../errors.ts";
import { Settings } from "../../host.ts";
import { newId } from "../../tokens.ts";
import { chosenScopes, readAmount } from "./forms.ts";

/** For looking. What changes something asks again by itself. */
const requireOperator = ({ operator }: Account) =>
  operator
    ? Effect.void
    : Effect.fail(refused("forbidden", "Only the operator of this server can open this."));

export const organizations = Effect.fn("portal.organizations")(function* (person: Account) {
  yield* requireOperator(person);
  const all = yield* everyOrganization();
  return { all, credits: (yield* Settings).credits, reference: yield* newId("manual") };
});
export const giveCredits = Effect.fn("portal.giveCredits")(function* (
  person: Account,
  form: URLSearchParams,
) {
  yield* addCredits(person, form.get("organization") ?? "", {
    credits: readAmount(form.get("credits")) ?? 0,
    note: (form.get("note") ?? "").slice(0, 200),
    reference: form.get("reference") ?? (yield* newId("manual")),
  });
});
export const limitCredits = (person: Account, form: URLSearchParams, unlimited: boolean) =>
  setUnlimited(person, form.get("organization") ?? "", unlimited);

export const people = Effect.fn("portal.everybody")(function* (person: Account) {
  yield* requireOperator(person);
  const { providers } = yield* Settings;
  return { all: yield* everyPerson(), passwords: providers.length === 0 };
});
export const remove = (person: Account, form: URLSearchParams) =>
  removePerson(person, form.get("person") ?? "");
export const signInLink = Effect.fn("portal.signInLink")(function* (
  person: Account,
  form: URLSearchParams,
) {
  const token = yield* createSignInLink(person, form.get("person") ?? "");
  return `${(yield* Settings).appOrigin}/signin/link/${token}`;
});

export const projects = Effect.fn("portal.projects")(function* (person: Account) {
  yield* requireOperator(person);
  return yield* everyProject();
});
export const disconnect = (person: Account, form: URLSearchParams) =>
  disconnectProject(person, form.get("project") ?? "");
export const giveToNew = Effect.fn("portal.giveToNew")(function* (
  person: Account,
  form: URLSearchParams,
) {
  yield* setStandard(person, {
    project: form.get("project") ?? "",
    scopes: yield* chosenScopes(form),
    existing: form.get("existing") === "yes",
  });
});
export const notForNew = (person: Account, form: URLSearchParams) =>
  setStandard(person, { project: form.get("project") ?? "", scopes: [] });
