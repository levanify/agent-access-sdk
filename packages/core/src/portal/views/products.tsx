/** Which products an organization may use through Kit. */
import { type Permit, type Principal, SCOPES } from "@agent-access/client";
import type { Child } from "@agent-kit/product/html/jsx-runtime";
import { isProduct } from "../../directory/rules.ts";
import type { Group, OrganizationOpened, Project } from "../../directory/types.ts";
import { Permission } from "./layout.tsx";
import { Act, insideOf, show, Table, type Visit } from "./shared.tsx";

/** Which product, and what agents may do in it. With whatever stands between the two. */
export const ProductFields = ({
  products,
  children,
}: {
  products: Project[];
  children?: Child;
}) => (
  <>
    <div class="field">
      <label for="project">Product</label>
      <select id="project" name="project">
        {products.map((product) => (
          <option value={product.id}>{product.name}</option>
        ))}
      </select>
    </div>
    {children}
    <fieldset>
      <legend>Agents may at most</legend>
      {SCOPES.map((scope) => (
        <Permission scope={scope} checked={scope !== "publish"} />
      ))}
    </fieldset>
  </>
);

export function productsPage(
  visit: Visit,
  page: {
    organization: OrganizationOpened;
    everything: Project[];
    permits: Permit[];
    all: Group[];
  },
) {
  const { person } = visit;
  const { organization, everything, permits, all } = page;
  const { id } = organization;
  const products = everything.filter(isProduct);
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
          Agents reach these through Agent Kit, once a person connects it. What each person may open
          is still decided in the product.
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
              <ProductFields products={products}>
                <div class="field">
                  <label for="principal">Who</label>
                  <select id="principal" name="principal">
                    <option value={`organization:${id}`}>Everybody</option>
                    {all.map((group) => (
                      <option value={`group:${group.id}`}>{group.name}</option>
                    ))}
                  </select>
                </div>
              </ProductFields>
              <button type="submit" name="do" value="permit" class="main">
                Save
              </button>
            </form>
          </section>
        )}
      </>
    ),
  });
}
