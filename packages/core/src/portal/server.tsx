/** For whoever runs this server: every organization and person, and the connected projects. */

import { AccessError } from "@agent-access/client";
import { addCredits, setUnlimited } from "../directory/credits.ts";
import { everyOrganization } from "../directory/organizations.ts";
import { createSignInLink, everyPerson, removePerson } from "../directory/people.ts";
import { setStandard } from "../directory/products.ts";
import { disconnectProject, projects } from "../directory/projects.ts";
import { isProduct } from "../directory/rules.ts";
import { newId } from "../ids.ts";
import { ask } from "../promises.ts";
import { Copy, Field, organizationPath } from "./layout.tsx";
import { chosenScopes, ProductFields } from "./products.tsx";
import {
  Act,
  amount,
  done,
  once,
  type PortalPage,
  readAmount,
  show,
  Table,
  type Visit,
} from "./shared.tsx";

function requireOperator({ person }: Visit) {
  if (!person.operator)
    throw new AccessError("forbidden", "Only the operator of this server can open this.");
}

export const serverOrganizations: PortalPage = {
  async view(visit) {
    requireOperator(visit);
    const all = await ask(visit.ctx, everyOrganization());
    const { credits } = visit.ctx.config;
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
                <input type="hidden" name="reference" value={newId("manual")} />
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
  },
  actions: {
    async credits(visit, form) {
      await ask(
        visit.ctx,
        addCredits(visit.person, form.get("organization") ?? "", {
          credits: readAmount(form.get("credits")) ?? 0,
          note: (form.get("note") ?? "").slice(0, 200),
          reference: form.get("reference") ?? newId("manual"),
        }),
      );
      return done(visit, "credits-added");
    },
    async unlimited(visit, form) {
      await ask(visit.ctx, setUnlimited(visit.person, form.get("organization") ?? "", true));
      return done(visit, "saved");
    },
    async limited(visit, form) {
      await ask(visit.ctx, setUnlimited(visit.person, form.get("organization") ?? "", false));
      return done(visit, "saved");
    },
  },
};

export const serverPeople: PortalPage = {
  async view(visit) {
    requireOperator(visit);
    const passwords = visit.ctx.config.providers.length === 0;
    return show(visit, {
      title: "People",
      place: "server/people",
      children: (
        <Table head={["Name", "Address", ""]}>
          {(await ask(visit.ctx, everyPerson())).map((row) => (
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
  },
  actions: {
    async remove(visit, form) {
      await ask(visit.ctx, removePerson(visit.person, form.get("person") ?? ""));
      return done(visit, "removed");
    },
    async link(visit, form) {
      const { ctx, person } = visit;
      const token = await ask(ctx, createSignInLink(person, form.get("person") ?? ""));
      return once(visit, {
        title: "Sign-in link",
        place: "server/people",
        copies: [["Link", `${ctx.config.appOrigin}/signin/link/${token}`]],
        children: (
          <p>
            Send it to them yourself. Whoever opens it can choose a new password, once, for 7 days.
          </p>
        ),
      });
    },
  },
};

export const serverProjects: PortalPage = {
  async view(visit) {
    requireOperator(visit);
    const all = await ask(visit.ctx, projects());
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
                Everybody in an organization can then use it through Agent Kit from the start. You
                can still end it for one organization, on its page <em>Products</em>.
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
              In a terminal, where you have Agent Access. The command asks for the owner key, and
              says what to set in the project.
            </p>
            <Copy
              text={`pnpm agent-access connect --server ${visit.ctx.config.appOrigin}`}
              label="the command"
            />
            <p>It can also change a project, and replace a secret that was lost.</p>
          </section>
        </>
      ),
    });
  },
  actions: {
    async disconnect(visit, form) {
      await ask(visit.ctx, disconnectProject(visit.person, form.get("project") ?? ""));
      return done(visit, "removed");
    },
    async standard(visit, form) {
      await ask(
        visit.ctx,
        setStandard(visit.person, {
          project: form.get("project") ?? "",
          scopes: chosenScopes(form),
          existing: form.get("existing") === "yes",
        }),
      );
      return done(visit, "saved");
    },
    async end(visit, form) {
      const project = form.get("project") ?? "";
      await ask(visit.ctx, setStandard(visit.person, { project, scopes: [] }));
      return done(visit, "saved");
    },
  },
};
