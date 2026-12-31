/** Which products an organization may use through Kit. Its admins see it, and the operator decides. */
import type { Principal, Scope } from "@agent-access/client";
import { Effect } from "effect";
import { administer, groups } from "../../directory/organizations.ts";
import { permit, permitsOf } from "../../directory/products.ts";
import { projects } from "../../directory/projects.ts";
import type { Account } from "../../directory/types.ts";
import { refused } from "../../errors.ts";
import { chosenScopes } from "./forms.ts";

export const products = Effect.fn("portal.products")(function* (person: Account, id: string) {
  const organization = yield* administer(person, id);
  const [everything, permits, all] = yield* Effect.all([projects(), permitsOf(id), groups(id)], {
    concurrency: 3,
  });
  return { organization, everything, permits, all };
});

/** The form is on the page of one organization, and changes nothing in another. */
const permitHere = Effect.fnUntraced(function* (
  person: Account,
  id: string,
  form: URLSearchParams,
  scopes: Scope[],
) {
  const wanted = form.get("principal") ?? "";
  const isOurs = (principal: string): principal is Principal =>
    principal === `organization:${id}` || principal.startsWith(`member:${id}:`);
  const group = (yield* isOurs(wanted) ? Effect.succeed([]) : groups(id)).find(
    (each) => wanted === `group:${each.id}`,
  );
  const principal = isOurs(wanted) ? wanted : group && (`group:${group.id}` as const);
  if (!principal) return yield* refused("invalid", "Choose somebody in this organization.");
  yield* permit(person, { project: form.get("project") ?? "", principal, scopes });
});

export const addProduct = Effect.fn("portal.addProduct")(function* (
  person: Account,
  id: string,
  form: URLSearchParams,
) {
  yield* permitHere(person, id, form, yield* chosenScopes(form));
});
export const endProduct = (person: Account, id: string, form: URLSearchParams) =>
  permitHere(person, id, form, []);
