/** For whoever runs this server. */
import { isProduct } from "../../directory/rules.ts";
import type { Account, OrganizationSummary, Project } from "../../directory/types.ts";
import { Copy, Field, organizationPath } from "./layout.tsx";
import { ProductFields } from "./products.tsx";
import { Act, amount, once, show, Table, type Visit } from "./shared.tsx";

export function organizationsPage(
  visit: Visit,
  page: {
    all: Omit<OrganizationSummary, "role">[];
    /** Whether this server counts credits. */
    credits: boolean;
    /** Sending the form twice adds the credits once, because it carries this. */
    reference: string;
  },
) {
  const { all, credits, reference } = page;
  return show(visit, {
    title: "Organizations",
    place: "server/organizations",
    children: (
      <>
        {all.length === 0 && (
          <p class="empty">
            None yet. <a href="/">Create the first one</a> on your start page.
          </p>
        )}
        {all.length > 0 && (
          <Table
            head={["Name", { number: "People" }, { number: "Credits" }, ...(credits ? [""] : [])]}
          >
            {all.map((row) => (
              <tr>
                <th scope="row">
                  <a href={organizationPath(row.id, "overview")}>{row.name}</a>
                </th>
                <td class="number">{row.people}</td>
                <td class="number">{row.credits === null ? "No limit" : amount(row.credits)}</td>
                {credits && (
                  <td class="do">
                    <Act
                      action={row.credits === null ? "limited" : "unlimited"}
                      values={{ organization: row.id }}
                      look="text"
                      label={`${row.credits === null ? "Limit the credits of" : "Stop limiting the credits of"} ${row.name}`}
                    >
                      {row.credits === null ? "Limit credits" : "Make unlimited"}
                    </Act>
                  </td>
                )}
              </tr>
            ))}
          </Table>
        )}
        {credits && all.length > 0 && (
          <section aria-labelledby="add">
            <h2 id="add">Add credits</h2>
            <form method="post" class="row">
              {/* Sending the form twice adds the credits once. */}
              <input type="hidden" name="reference" value={reference} />
              <div class="field">
                <label for="organization">Organization</label>
                <select id="organization" name="organization">
                  {all.map(({ id, name }) => (
                    <option value={id}>{name}</option>
                  ))}
                </select>
              </div>
              <Field label="Credits" name="credits" inputmode="decimal" required />
              <Field label="Reason" name="note" maxlength={200} required />
              <button type="submit" name="do" value="credits" class="main">
                Add
              </button>
            </form>
          </section>
        )}
      </>
    ),
  });
}

export const everybodyPage = (
  visit: Visit,
  { all, passwords }: { all: Account[]; passwords: boolean },
) =>
  show(visit, {
    title: "People",
    place: "server/people",
    children: (
      <Table head={["Name", "Address", ""]}>
        {all.map((row) => (
          <tr>
            <th scope="row">
              {row.name}
              <small>{row.email}</small>
            </th>
            <td>
              {row.operator ? "Runs this server" : row.confirmed ? "Confirmed" : "Not confirmed"}
            </td>
            <td class="do">
              {!row.operator && (
                <div class="row middle">
                  {passwords && (
                    <Act
                      action="link"
                      values={{ person: row.id }}
                      look="text"
                      label={`Make a sign-in link for ${row.name}`}
                    >
                      Forgot password
                    </Act>
                  )}
                  <Act
                    action="remove"
                    values={{ person: row.id }}
                    look="text"
                    label={`Remove ${row.name}`}
                    confirm={`Remove ${row.name} from this server? They lose their account, every organization and every share. This cannot be undone.`}
                  >
                    Remove
                  </Act>
                </div>
              )}
            </td>
          </tr>
        ))}
      </Table>
    ),
  });

export const linkPage = (visit: Visit, link: string) =>
  once(visit, {
    title: "Sign-in link",
    place: "server/people",
    copies: [["Link", link]],
    children: (
      <p>Send it to them yourself. Whoever opens it can choose a new password, once, for 7 days.</p>
    ),
  });

export function projectsPage(visit: Visit, all: Project[]) {
  const products = all.filter(isProduct);
  return show(visit, {
    title: "Projects",
    place: "server/projects",
    children: (
      <>
        <p>People sign in to these with their account here. A project can ask who anybody is.</p>
        {all.length > 0 ? (
          <Table head={["Name", "For agents", ""]}>
            {all.map((row) => (
              <tr>
                <th scope="row">
                  {row.name}
                  <small>{row.url}</small>
                </th>
                <td>
                  {row.resource ? row.scopes.join(", ") : "No"}
                  {row.resource && <small>{row.resource}</small>}
                  {row.standard && (
                    <small>Every new organization gets it: {row.standard.join(", ")}</small>
                  )}
                </td>
                <td class="do">
                  <div class="row middle">
                    {row.standard && (
                      <Act
                        action="end"
                        values={{ project: row.id }}
                        look="text"
                        label={`Do not give ${row.name} to new organizations`}
                      >
                        Not for new ones
                      </Act>
                    )}
                    <Act
                      action="disconnect"
                      values={{ project: row.id }}
                      look="text"
                      label={`Disconnect ${row.name}`}
                      confirm={`Disconnect ${row.name}? Nobody can sign in to it any more, and all agents connected to it stop.`}
                    >
                      Disconnect
                    </Act>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <p class="empty">None yet.</p>
        )}
        {products.length > 0 && (
          <section aria-labelledby="standard">
            <h2 id="standard">Give a product to every new organization</h2>
            <p>
              Everybody in an organization can then use it through Agent Kit from the start. You can
              still end it for one organization, on its page <em>Products</em>.
            </p>
            <form method="post" class="stack">
              <ProductFields products={products} />
              <label class="choice">
                <input type="checkbox" name="existing" value="yes" />
                <span>
                  Also give it to the organizations there are
                  <small>Those that have it already keep what they have.</small>
                </span>
              </label>
              <button type="submit" name="do" value="standard" class="main">
                Save
              </button>
            </form>
          </section>
        )}
        <section aria-labelledby="connect">
          <h2 id="connect">Connect a project</h2>
          <p>
            In a terminal, where you have Agent Access. The command asks for the owner key, and says
            what to set in the project.
          </p>
          <Copy
            text={`pnpm agent-access connect --server ${visit.appOrigin}`}
            label="the command"
          />
          <p>It can also change a project, and replace a secret that was lost.</p>
        </section>
      </>
    ),
  });
}
