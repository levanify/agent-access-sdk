/** Which products an organization may use through Kit. Its admins see it, and the operator decides. */
import { AccessError, type Principal, SCOPES } from "@agent-access/client";
import { administer, groups } from "../directory/organizations.ts";
import { permit, permitsOf } from "../directory/products.ts";
import { projects } from "../directory/projects.ts";
import { Permission } from "./layout.tsx";
import { Act, done, insideOf, type PortalPage, show, Table, unknownAction } from "./shared.tsx";

export function productsPage(id: string): PortalPage {
  return {
    async view(visit) {
      const { ctx, person } = visit;
      const organization = await administer(ctx, person, id);
      const [everything, permits, all] = await Promise.all([
        projects(ctx),
        permitsOf(ctx, id),
        groups(ctx, id),
      ]);
      const products = everything.filter(({ kind, resource }) => resource && kind !== "gateway");
      const whoIs = (principal: Principal) =>
        principal === `organization:${id}`
          ? "Everybody"
          : principal.startsWith("group:")
            ? (all.find((group) => principal === `group:${group.id}`)?.name ?? "Removed group")
            : "One member";
      return show(visit, {
        title: "Products",
        place: "products",
        inside: insideOf(organization),
        children: (
          <>
            <p>
              Agents reach these through Agent Kit, once a person connects it. What each person may
              open is still decided in the product.
            </p>
            {permits.length > 0 ? (
              <Table head={["Product", "Who", "Agents may", ...(person.operator ? [""] : [])]}>
                {permits.map(({ project, principal, scopes }) => {
                  const name = products.find((one) => one.id === project)?.name ?? "Removed";
                  return (
                    <tr>
                      <th scope="row">{name}</th>
                      <td>{whoIs(principal)}</td>
                      <td>{scopes.join(", ")}</td>
                      {person.operator && (
                        <td class="do">
                          <Act
                            action="end"
                            values={{ project, principal }}
                            look="text"
                            label={`End ${name} for ${whoIs(principal)}`}
                            confirm={`End ${name} for ${whoIs(principal)}? Agents lose it at once.`}
                          >
                            End
                          </Act>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </Table>
            ) : (
              <p class="empty">
                None yet. {!person.operator && "Ask whoever runs this server to add one."}
              </p>
            )}
            {person.operator && products.length > 0 && (
              <section aria-labelledby="permit">
                <h2 id="permit">Add or change a product</h2>
                <form method="post" class="stack">
                  <div class="field">
                    <label for="project">Product</label>
                    <select id="project" name="project">
                      {products.map((product) => (
                        <option value={product.id}>{product.name}</option>
                      ))}
                    </select>
                  </div>
                  <div class="field">
                    <label for="principal">Who</label>
                    <select id="principal" name="principal">
                      <option value={`organization:${id}`}>Everybody</option>
                      {all.map((group) => (
                        <option value={`group:${group.id}`}>{group.name}</option>
                      ))}
                    </select>
                  </div>
                  <fieldset>
                    <legend>Agents may at most</legend>
                    {SCOPES.map((scope) => (
                      <Permission scope={scope} checked={scope !== "publish"} />
                    ))}
                  </fieldset>
                  <button type="submit" name="do" value="permit" class="main">
                    Save
                  </button>
                </form>
              </section>
            )}
          </>
        ),
      });
    },
    async act(visit, action, form) {
      if (action !== "permit" && action !== "end") throw unknownAction();
      const principal = (form.get("principal") ?? "") as Principal;
      // The form is on the page of one organization, and changes nothing in another.
      const isOurs =
        principal === `organization:${id}` ||
        principal.startsWith(`member:${id}:`) ||
        (await groups(visit.ctx, id)).some((group) => principal === `group:${group.id}`);
      if (!isOurs) throw new AccessError("invalid", "Choose somebody in this organization.");
      await permit(visit.ctx, visit.person, {
        project: form.get("project") ?? "",
        principal,
        scopes:
          action === "end" ? [] : SCOPES.filter((scope) => form.getAll("scope").includes(scope)),
      });
      return done(visit, action === "end" ? "removed" : "saved");
    },
  };
}
