/** Which products people may use through Kit. The operator permits them for each organization. */
import {
  AccessError,
  type OperatorApi,
  type Permit,
  type Principal,
  type Scope,
} from "@agent-access/client";
import { all, first, guard, guarded, sql } from "../db/sql.ts";
import { newId } from "../ids.ts";
import type { Context, Statement } from "../ports.ts";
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
async function named({ ports }: Context, principal: Principal) {
  const found = await first<{ organization: string; who: string }>(
    ports.db,
    findPrincipal(principal),
  );
  if (found) return found;
  throw new AccessError(
    "not_found",
    "There is no such organization, group or member. Reload the page.",
  );
}

export const isProduct = ({ resource, kind }: Project) => resource !== null && kind !== "gateway";
/** What can be given of what somebody wants to give. No scopes stays none. */
function offered(product: Project, wanted: readonly Scope[]): Scope[] {
  if (!isProduct(product))
    throw new AccessError("invalid", `Agents do not use ${product.name} through Kit.`);
  const scopes = product.scopes.filter((scope) => wanted.includes(scope));
  if (wanted.length && !scopes.includes("read"))
    throw new AccessError("invalid", "Whoever may use a product may at least read in it.");
  return scopes;
}

/** Replaces what this principal could do with the product. No scopes ends it. */
export async function permit(ctx: Context, by: Account, wanted: Permit): Promise<void> {
  requireOperator(by);
  const product = await projectById(ctx, wanted.project);
  const scopes = offered(product, wanted.scopes);
  const { organization, who } = await named(ctx, wanted.principal);
  if (!scopes.length) {
    await ctx.ports.db.batch([
      sql`DELETE FROM product_permits
          WHERE project_id = ${product.id} AND principal = ${wanted.principal}`,
      logged(ctx, organization, by.id, "product.ended", { product: product.name, who }),
    ]);
    return;
  }
  const principal = findPrincipal(wanted.principal);
  // Those from before there were handles have none.
  const handle = product.handle ?? (await freeHandle(ctx, product.name));
  await guarded(
    ctx.ports.db,
    [
      guard(sql`EXISTS (SELECT 1 FROM projects WHERE id = ${product.id})`),
      // Whoever is invited again would find it waiting for them.
      guard({ sql: `EXISTS (${principal.sql})`, params: principal.params ?? [] }),
      sql`UPDATE projects SET handle = ${handle} WHERE id = ${product.id} AND handle IS NULL`,
      sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
          VALUES (${product.id}, ${wanted.principal}, ${organization}, ${JSON.stringify(scopes)})
          ON CONFLICT (project_id, principal) DO UPDATE SET scopes = excluded.scopes`,
      logged(ctx, organization, by.id, "product.permitted", {
        product: product.name,
        who,
        scopes,
      }),
    ],
    () => new AccessError("conflict", "Something was removed meanwhile. Reload the page."),
  );
}

/** Permits a product in every new organization, and with `existing` in those that are there. */
export async function setStandard(
  ctx: Context,
  by: Account,
  { project, scopes: wanted, existing }: OperatorApi["standard"]["input"],
): Promise<void> {
  requireOperator(by);
  const product = await projectById(ctx, project);
  if (!wanted.length) {
    if (existing)
      throw new AccessError(
        "invalid",
        "Without scopes, new organizations do not get it any more. End it one by one in those that have it.",
      );
    await ctx.ports.db.batch([sql`UPDATE projects SET standard = NULL WHERE id = ${product.id}`]);
    return;
  }
  const scopes = offered(product, wanted);
  const handle = product.handle ?? (await freeHandle(ctx, product.name));
  const there = guard(sql`EXISTS (SELECT 1 FROM projects WHERE id = ${product.id})`);
  const gone = () =>
    new AccessError("conflict", "That product was removed meanwhile. Reload the page.");
  await guarded(
    ctx.ports.db,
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
  await guarded(
    ctx.ports.db,
    [
      there,
      // As `logged`, for each organization that gets it now.
      sql`INSERT INTO activity (id, organization_id, at, person_id, action, detail)
          SELECT ${newId("act")} || '_' || o.id, o.id, ${ctx.ports.now().toISOString()}, ${by.id},
                 'product.permitted', ${detail}
          FROM organizations o WHERE NOT EXISTS (SELECT 1 FROM product_permits
            WHERE project_id = ${product.id} AND principal = 'organization:' || o.id)`,
      sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
          SELECT ${product.id}, 'organization:' || id, id, ${JSON.stringify(scopes)}
          FROM organizations WHERE TRUE ON CONFLICT (project_id, principal) DO NOTHING`,
    ],
    gone,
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
