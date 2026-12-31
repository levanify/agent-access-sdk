/** Which products people may use through Kit. The operator permits them for each organization. */

import type { OperatorApi, Permit, Principal, Scope } from "@agent-access/client";
import { Effect } from "effect";
import { all, batch, first, guarded } from "../db/database.ts";
import { guard, sql } from "../db/statement.ts";
import { refused } from "../errors.ts";
import { currentTime } from "../host.ts";
import type { Statement } from "../ports.ts";

import { storedTexts } from "../stored.ts";
import { newId } from "../tokens.ts";
import { logged } from "./activity.ts";
import { identityOf } from "./identity.ts";
import type { Account } from "./people.ts";
import {
  freeHandle,
  onlyScopes,
  type Project,
  projectById,
  projects,
  requireOperator,
} from "./projects.ts";

interface PermitRow {
  project_id: string;
  principal: string;
  scopes: string;
}
const toPermit = (row: PermitRow): Permit => ({
  project: row.project_id,
  principal: row.principal as Principal,
  scopes: onlyScopes(storedTexts(row.scopes)),
});

export const permitsOf = Effect.fn("products.permitsOf")(function* (organization: string) {
  const rows = yield* all<PermitRow>(
    sql`SELECT project_id, principal, scopes FROM product_permits
        WHERE organization_id = ${organization} ORDER BY project_id, principal`,
  );
  return rows.map(toPermit);
});
export const everyPermit = Effect.fn("products.everyPermit")(function* () {
  const rows = yield* all<PermitRow>(
    sql`SELECT project_id, principal, scopes FROM product_permits ORDER BY project_id, principal`,
  );
  return rows.map(toPermit);
});

/** Finds an organization, a group or a member, with its organization and what people read there. */
function findPrincipal(principal: Principal): Statement {
  const [kind, one = "", person = ""] = principal.split(":");
  if (kind === "group")
    return sql`SELECT organization_id AS organization, name AS who FROM people_groups WHERE id = ${one}`;
  if (kind === "member")
    return sql`SELECT m.organization_id AS organization, p.name AS who
               FROM memberships m JOIN auth_user p ON p.id = m.person_id
               WHERE m.organization_id = ${one} AND m.person_id = ${person}`;
  return sql`SELECT id AS organization, 'everybody' AS who FROM organizations WHERE id = ${one}`;
}
const named = Effect.fnUntraced(function* (principal: Principal) {
  const found = yield* first<{ organization: string; who: string }>(findPrincipal(principal));
  if (found) return found;
  return yield* refused(
    "not_found",
    "There is no such organization, group or member. Reload the page.",
  );
});

export const isProduct = ({ resource, kind }: Project) => resource !== null && kind !== "gateway";
/** What can be given of what somebody wants to give. No scopes stays none. */
const offered = Effect.fnUntraced(function* (product: Project, wanted: readonly Scope[]) {
  if (!isProduct(product))
    return yield* refused("invalid", `Agents do not use ${product.name} through Kit.`);
  const scopes = product.scopes.filter((scope) => wanted.includes(scope));
  if (wanted.length && !scopes.includes("read"))
    return yield* refused("invalid", "Whoever may use a product may at least read in it.");
  return scopes;
});

/** Replaces what this principal could do with the product. No scopes ends it. */
export const permit = Effect.fn("products.permit")(function* (by: Account, wanted: Permit) {
  yield* requireOperator(by);
  const product = yield* projectById(wanted.project);
  const scopes = yield* offered(product, wanted.scopes);
  const { organization, who } = yield* named(wanted.principal);
  if (!scopes.length) {
    yield* batch([
      sql`DELETE FROM product_permits
          WHERE project_id = ${product.id} AND principal = ${wanted.principal}`,
      yield* logged(organization, by.id, "product.ended", { product: product.name, who }),
    ]);
    return;
  }
  const principal = findPrincipal(wanted.principal);
  // Those from before there were handles have none.
  const handle = product.handle ?? (yield* freeHandle(product.name));
  yield* guarded(
    [
      guard(sql`EXISTS (SELECT 1 FROM projects WHERE id = ${product.id})`),
      // Whoever is invited again would find it waiting for them.
      guard({ sql: `EXISTS (${principal.sql})`, params: principal.params ?? [] }),
      sql`UPDATE projects SET handle = ${handle} WHERE id = ${product.id} AND handle IS NULL`,
      sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
          VALUES (${product.id}, ${wanted.principal}, ${organization}, ${JSON.stringify(scopes)})
          ON CONFLICT (project_id, principal) DO UPDATE SET scopes = excluded.scopes`,
      yield* logged(organization, by.id, "product.permitted", {
        product: product.name,
        who,
        scopes,
      }),
    ],
    () => refused("conflict", "Something was removed meanwhile. Reload the page."),
  );
});

/** Permits a product in every new organization, and with `existing` in those that are there. */
export const setStandard = Effect.fn("products.setStandard")(function* (
  by: Account,
  { project, scopes: wanted, existing }: OperatorApi["standard"]["input"],
) {
  yield* requireOperator(by);
  const product = yield* projectById(project);
  if (!wanted.length) {
    if (existing)
      return yield* refused(
        "invalid",
        "Without scopes, new organizations do not get it any more. End it one by one in those that have it.",
      );
    yield* batch([sql`UPDATE projects SET standard = NULL WHERE id = ${product.id}`]);
    return;
  }
  const scopes = yield* offered(product, wanted);
  const handle = product.handle ?? (yield* freeHandle(product.name));
  const there = guard(sql`EXISTS (SELECT 1 FROM projects WHERE id = ${product.id})`);
  const gone = () => refused("conflict", "That product was removed meanwhile. Reload the page.");
  yield* guarded(
    [
      there,
      sql`UPDATE projects SET standard = ${JSON.stringify(scopes)}, handle = COALESCE(handle, ${handle})
          WHERE id = ${product.id}`,
    ],
    gone,
  );
  if (!existing) return;
  // Not in the batch above. There, each organization made meanwhile reads what this writes, and this
  // reads what that writes, so on a busy server Postgres would never let it through. From here on new
  // ones get the product by themselves. If this one fails, doing it again gives it to the rest.
  const detail = JSON.stringify({ product: product.name, who: "everybody", scopes });
  yield* guarded(
    [
      there,
      // As `logged`, for each organization that gets it now.
      sql`INSERT INTO activity (id, organization_id, at, person_id, action, detail)
          SELECT ${yield* newId("act")} || '_' || o.id, o.id, ${(yield* currentTime).toISOString()}, ${by.id},
                 'product.permitted', ${detail}
          FROM organizations o WHERE NOT EXISTS (SELECT 1 FROM product_permits
            WHERE project_id = ${product.id} AND principal = 'organization:' || o.id)`,
      sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
          SELECT ${product.id}, 'organization:' || id, id, ${JSON.stringify(scopes)}
          FROM organizations WHERE TRUE ON CONFLICT (project_id, principal) DO NOTHING`,
    ],
    gone,
  );
});

export interface Product extends Project {
  handle: string;
  resource: string;
  personal: boolean;
}

/** What somebody may use in an organization, with the scopes that all their permits add up to. */
export const permittedProducts = Effect.fn("products.permittedProducts")(function* (
  organization: string,
  principals: readonly Principal[],
) {
  const [everything, permits] = yield* Effect.all([projects(), permitsOf(organization)], {
    concurrency: 8,
  });
  const mine = permits.filter(({ principal }) => principals.includes(principal));
  return everything.flatMap((project) => {
    const { resource, handle } = project;
    if (!resource || !handle || project.kind === "gateway") return [];
    const given = mine.filter((one) => one.project === project.id).flatMap((one) => one.scopes);
    const scopes = project.scopes.filter((scope: Scope) => given.includes(scope));
    if (!scopes.includes("read")) return [];
    return [{ ...project, resource, handle, scopes, personal: project.kind === "personal" }];
  });
});

export const availableProducts = Effect.fn("products.availableProducts")(function* (
  person: string,
  organization: string,
) {
  const identity = yield* identityOf(person, { organization });
  return identity ? yield* permittedProducts(organization, identity.principals) : [];
});

/** Keep each organization's defaults separate even when the same person belongs to both. */
export const productChoices = Effect.fn("products.productChoices")(function* (
  person: string,
  organizations: { id: string; name: string }[],
) {
  const choices = [];
  for (const org of organizations) {
    const products = yield* availableProducts(person, org.id);
    if (products.length) choices.push({ ...org, products });
  }
  return choices;
});

/** How a connection keeps what somebody chose. Personal products are never part of "*". */
const chosenAs = ({ id, personal }: Product) => (personal ? `private:${id}` : id);
export const isChosen = (targets: readonly string[], product: Product) =>
  targets.includes(chosenAs(product)) || (!product.personal && targets.includes("*"));

export function chosenProducts(form: URLSearchParams) {
  const org = form.get("organization");
  const suffix = form.has("grouped") ? `.${org}` : "";
  return [
    ...form.getAll(`product${suffix}`).filter((id) => id !== "*"),
    ...(form.get(`allProducts${suffix}`) === "yes" ? ["*"] : []),
  ];
}

/** What is kept of a choice. Refused when nothing of it is available. */
export const targetsOf = Effect.fn("products.targetsOf")(function* (
  person: string,
  organization: string,
  chosen: readonly string[],
) {
  const available = yield* availableProducts(person, organization);
  const work = available.filter(({ personal }) => !personal);
  // Somebody who unticks one product means it, whatever the box for all of them says.
  const everything =
    chosen.includes("*") && work.length > 0 && work.every(({ id }) => chosen.includes(id));
  const targets = available
    .filter(({ id, personal }) => chosen.includes(id) && (personal || !everything))
    .map(chosenAs);
  if (everything) targets.push("*");
  if (!targets.length)
    return yield* refused("forbidden", "Choose a product available in this organization.");
  return targets.sort();
});
