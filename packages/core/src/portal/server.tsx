/** For whoever runs this server: every organization and person, and the connected projects. */
import { AccessError } from "@agent-access/client";
import { addCredits, setUnlimited } from "../directory/credits.ts";
import { everyOrganization } from "../directory/organizations.ts";
import { createSignInLink, everyPerson, removePerson } from "../directory/people.ts";
import { connectProject, disconnectProject, onlyScopes, projects } from "../directory/projects.ts";
import { newId } from "../ids.ts";
import { Field, organizationPath, Permission } from "./layout.tsx";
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
    const all = await everyOrganization(visit.ctx);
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
  async act(visit, action, form) {
    requireOperator(visit);
    const { ctx, person } = visit;
    const organization = form.get("organization") ?? "";
    if (action === "credits") {
      await addCredits(ctx, person, organization, {
        credits: readAmount(form.get("credits")) ?? 0,
        note: (form.get("note") ?? "").slice(0, 200),
        reference: form.get("reference") ?? newId("manual"),
      });
      return done(visit, "credits-added");
    }
    await setUnlimited(ctx, person, organization, action === "unlimited");
    return done(visit, "saved");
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
          {(await everyPerson(visit.ctx)).map((row) => (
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
  async act(visit, action, form) {
    requireOperator(visit);
    const { ctx, person } = visit;
    const target = form.get("person") ?? "";
    if (action === "remove") {
      await removePerson(ctx, person, target);
      return done(visit, "removed");
    }
    const token = await createSignInLink(ctx, person, target);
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
};

export const serverProjects: PortalPage = {
  async view(visit) {
    requireOperator(visit);
    const all = await projects(visit.ctx);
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
                  </td>
                  <td class="do">
                    <Act
                      action="disconnect"
                      values={{ project: row.id }}
                      look="text"
                      label={`Disconnect ${row.name}`}
                      confirm={`Disconnect ${row.name}? Nobody can sign in to it any more, and all agents connected to it stop.`}
                    >
                      Disconnect
                    </Act>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <p class="empty">None yet.</p>
          )}
          <section aria-labelledby="connect">
            <h2 id="connect">Connect a project</h2>
            <form method="post" class="stack">
              <Field label="Name" name="name" maxlength={60} required />
              <Field
                label="Address"
                name="url"
                type="url"
                placeholder="https://boards.example.com"
                required
              />
              <Field
                label="Sign-in address"
                name="callback"
                type="url"
                placeholder="https://boards.example.com/access/callback"
                required
                hint="Where it takes people back to. Its documentation says which."
              />
              <Field
                label="MCP address"
                name="resource"
                type="url"
                placeholder="https://boards.example.com/mcp"
                hint="Leave it empty if agents cannot use it."
              />
              <fieldset>
                <legend>Agents may be allowed to</legend>
                {(["read", "write", "publish"] as const).map((scope) => (
                  <Permission scope={scope} checked={scope !== "publish"} />
                ))}
              </fieldset>
              <button type="submit" name="do" value="connect" class="main">
                Connect
              </button>
            </form>
          </section>
        </>
      ),
    });
  },
  async act(visit, action, form) {
    requireOperator(visit);
    const { ctx, person } = visit;
    if (action === "disconnect") {
      await disconnectProject(ctx, person, form.get("project") ?? "");
      return done(visit, "removed");
    }
    const text = (name: string) => form.get(name) ?? "";
    const { id, secret } = await connectProject(ctx, person, {
      name: text("name"),
      url: text("url"),
      callback: text("callback"),
      resource: text("resource"),
      scopes: onlyScopes(form.getAll("scope")),
    });
    return once(visit, {
      title: "Project connected",
      place: "server/projects",
      copies: [
        [
          "Settings",
          `AGENT_ACCESS_URL=${ctx.config.appOrigin}\nAGENT_ACCESS_ID=${id}\nAGENT_ACCESS_SECRET=${secret}`,
        ],
      ],
      children: (
        <p>
          Put these in the project's settings now, because the secret is not shown again. A project
          that only knows OpenID Connect uses them as issuer, client ID and client secret.
        </p>
      ),
    });
  },
};
