/** Which products people may use through Kit. The operator permits them for each organization. */
import { AccessError, type Permit, type Principal, type Scope } from "@agent-access/client";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import type { Context } from "../ports.ts";
import { logged } from "./activity.ts";
import { identityOf } from "./identity.ts";
import { type Account, personById } from "./people.ts";
import { onlyScopes, type Project, projectById, projects, requireOperator } from "./projects.ts";

interface PermitRow {
  project_id: string;
  principal: string;
  scopes: string;
}
const toPermit = (row: PermitRow): Permit => ({
  project: row.project_id,
  principal: row.principal as Principal,
  scopes: onlyScopes(JSON.parse(row.scopes) as string[]),
});

export async function permitsOf({ ports }: Context, organization: string): Promise<Permit[]> {
  const rows = await all<PermitRow>(
    ports.db,
    sql`SELECT project_id, principal, scopes FROM product_permits
        WHERE organization_id = ${organization} ORDER BY project_id, principal`,
  );
  return rows.map(toPermit);
}
export async function everyPermit({ ports }: Context): Promise<Permit[]> {
  const rows = await all<PermitRow>(
    ports.db,
    sql`SELECT project_id, principal, scopes FROM product_permits ORDER BY project_id, principal`,
  );
  return rows.map(toPermit);
}

/** What people read in the activity of the organization, and the organization itself. */
async function named(ctx: Context, principal: Principal) {
  const [kind = "", one = "", person = ""] = principal.split(":");
  const { db } = ctx.ports;
  if (
    kind === "organization" &&
    (await first(db, sql`SELECT 1 AS n FROM organizations WHERE id = ${one}`))
  )
    return { organization: one, who: "everybody" };
  if (kind === "group") {
    const group = await first<{ organization_id: string; name: string }>(
      db,
      sql`SELECT organization_id, name FROM people_groups WHERE id = ${one}`,
    );
    if (group) return { organization: group.organization_id, who: group.name };
  }
  if (kind === "member") {
    const found = await first(
      db,
      sql`SELECT 1 AS n FROM memberships WHERE organization_id = ${one} AND person_id = ${person}`,
    );
    const account = found ? await personById(ctx, person) : null;
    if (account) return { organization: one, who: account.name };
  }
  throw new AccessError(
    "not_found",
    "There is no such organization, group or member. Reload the page.",
  );
}

/** Replaces what this principal could do with the product. No scopes ends it. */
export async function permit(ctx: Context, by: Account, wanted: Permit): Promise<void> {
  requireOperator(by);
  const product = await projectById(ctx, wanted.project);
  if (!product.resource || product.kind === "gateway")
    throw new AccessError("invalid", `Agents do not use ${product.name} through Kit.`);
  const { organization, who } = await named(ctx, wanted.principal);
  if (!wanted.scopes.length) {
    await ctx.ports.db.batch([
      sql`DELETE FROM product_permits
          WHERE project_id = ${product.id} AND principal = ${wanted.principal}`,
      logged(ctx, organization, by.id, "product.ended", { product: product.name, who }),
    ]);
    return;
  }
  const scopes = product.scopes.filter((scope) => wanted.scopes.includes(scope));
  if (!scopes.includes("read"))
    throw new AccessError("invalid", "Whoever may use a product may at least read in it.");
  await guarded(
    ctx.ports.db,
    [
      guard(sql`EXISTS (SELECT 1 FROM projects WHERE id = ${product.id})`),
      sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
          VALUES (${product.id}, ${wanted.principal}, ${organization}, ${JSON.stringify(scopes)})
          ON CONFLICT (project_id, principal) DO UPDATE SET scopes = excluded.scopes`,
      logged(ctx, organization, by.id, "product.permitted", {
        product: product.name,
        who,
        scopes,
      }),
    ],
    () => new AccessError("conflict", `${product.name} was disconnected meanwhile.`),
  );
}

export interface Product extends Project {
  handle: string;
  resource: string;
  personal: boolean;
}

/** What somebody may use in an organization, with the scopes that all their permits add up to. */
export async function permittedProducts(
  ctx: Context,
  organization: string,
  principals: readonly Principal[],
): Promise<Product[]> {
  const [everything, permits] = await Promise.all([projects(ctx), permitsOf(ctx, organization)]);
  const mine = permits.filter(({ principal }) => principals.includes(principal));
  return everything.flatMap((project) => {
    const { resource, handle } = project;
    if (!resource || !handle || project.kind === "gateway") return [];
    const given = mine.filter((one) => one.project === project.id).flatMap((one) => one.scopes);
    const scopes = project.scopes.filter((scope: Scope) => given.includes(scope));
    if (!scopes.includes("read")) return [];
    return [{ ...project, resource, handle, scopes, personal: project.kind === "personal" }];
  });
}

export async function availableProducts(
  ctx: Context,
  person: string,
  organization: string,
): Promise<Product[]> {
  const identity = await identityOf(ctx, person, { organization });
  return identity ? permittedProducts(ctx, organization, identity.principals) : [];
}

/** Keep each organization's defaults separate even when the same person belongs to both. */
export async function productChoices(
  ctx: Context,
  person: string,
  organizations: { id: string; name: string }[],
) {
  const choices = [];
  for (const org of organizations) {
    const products = await availableProducts(ctx, person, org.id);
    if (products.length) choices.push({ ...org, products });
  }
  return choices;
}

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
export async function targetsOf(
  ctx: Context,
  person: string,
  organization: string,
  chosen: readonly string[],
): Promise<string[]> {
  const available = await availableProducts(ctx, person, organization);
  const work = available.filter(({ personal }) => !personal);
  // Somebody who unticks one product means it, whatever the box for all of them says.
  const everything =
    chosen.includes("*") && work.length > 0 && work.every(({ id }) => chosen.includes(id));
  const targets = available
    .filter(({ id, personal }) => chosen.includes(id) && (personal || !everything))
    .map(chosenAs);
  if (everything) targets.push("*");
  if (!targets.length)
    throw new AccessError("forbidden", "Choose a product available in this organization.");
  return targets.sort();
}
