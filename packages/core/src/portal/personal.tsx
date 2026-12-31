/** What everybody has: the start page, the agents they connected, their account. */

import { AccessError } from "@agent-access/client";
import { Products, WorksFor } from "../auth/pages.tsx";
import { redirect } from "../auth/request.ts";
import { allow, connectionsOf, createKey, removeConnection } from "../directory/connections.ts";
import {
  createOrganization,
  mayCreateOrganizations,
  organizationsOf,
} from "../directory/organizations.ts";
import { changePassword, signOutEverywhere } from "../directory/people.ts";
import { productChoices } from "../directory/products.ts";
import { projects } from "../directory/projects.ts";
import { chosenProducts } from "../directory/rules.ts";
import { ask } from "../promises.ts";
import { Field, organizationPath, Permission } from "./layout.tsx";
import {
  Act,
  amount,
  done,
  once,
  type PortalPage,
  show,
  Table,
  type Visit,
  When,
} from "./shared.tsx";

export const home: PortalPage = {
  async view(visit) {
    const { ctx, person } = visit;
    const [mine, connected] = await Promise.all([
      ask(ctx, organizationsOf(person.id)),
      ask(ctx, projects()),
    ]);
    const may = await ask(ctx, mayCreateOrganizations(person));
    return show(visit, {
      title: "Home",
      heading: `Hello, ${person.name}`,
      place: "home",
      children: (
        <>
          {connected.length > 0 && (
            <section aria-labelledby="open">
              <h2 id="open">Open</h2>
              <ul class="cards">
                {connected.map(({ name, url }) => (
                  <li>
                    <a href={url}>
                      <strong>{name}</strong>
                      <small>{new URL(url).host}</small>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="organizations">
            <h2 id="organizations">Your organizations</h2>
            {mine.length > 0 ? (
              <ul class="cards">
                {mine.map(({ id, name, role, people, credits }) => (
                  <li>
                    <a href={organizationPath(id, "overview")}>
                      <strong>{name}</strong>
                      <small>
                        {people} {people === 1 ? "person" : "people"}
                        {role === "admin" && ", you are an admin"}
                      </small>
                      {credits !== null && <small>{amount(credits)} credits left</small>}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p class="empty">
                You are in no organization yet.{" "}
                {may
                  ? "Create one to work with others, or open an invitation you were sent."
                  : "Open the invitation you were sent, or ask an admin for one."}
              </p>
            )}
            {may && (
              <form method="post" class="row">
                <Field label="New organization" name="name" maxlength={100} required />
                <button type="submit" name="do" value="create" class={mine.length ? "" : "main"}>
                  Create
                </button>
              </form>
            )}
          </section>
        </>
      ),
    });
  },
  actions: {
    async create(visit, form) {
      const id = await ask(visit.ctx, createOrganization(visit.person, form.get("name") ?? ""));
      return done(visit, "created", organizationPath(id, "overview"));
    },
  },
};

export const agents: PortalPage = {
  async view(visit) {
    const { ctx, person } = visit;
    const [connections, mine, all] = await Promise.all([
      ask(ctx, connectionsOf(person.id)),
      ask(ctx, organizationsOf(person.id)),
      ask(ctx, projects()),
    ]);
    const open = all.filter((project) => project.resource);
    return show(visit, {
      title: "Your agents",
      place: "agents",
      children: (
        <>
          <section aria-labelledby="connected">
            <h2 id="connected">Connected</h2>
            {connections.length > 0 ? (
              <Table head={["Agent", "Uses", "Works for", "May", "Last used", ""]}>
                {connections.map((c) => (
                  <tr>
                    <th scope="row">
                      {c.name}
                      {c.kind === "key" && <small>Key</small>}
                    </th>
                    <td>
                      {c.project}
                      {c.products.length > 0 && (
                        <small>
                          {c.products
                            .map((id) =>
                              id === "*"
                                ? "All current and future work products"
                                : (all.find((p) => p.id === id.replace(/^private:/, ""))?.name ??
                                  "Removed product"),
                            )
                            .join(", ")}
                        </small>
                      )}
                    </td>
                    <td>{c.organization ?? "Only you"}</td>
                    <td>{c.scopes.join(", ")}</td>
                    <td>{c.lastUsedAt ? <When at={c.lastUsedAt} /> : "Never"}</td>
                    <td class="do">
                      <Act
                        action="remove"
                        values={{ id: c.id }}
                        look="text"
                        label={`Remove ${c.name}`}
                        confirm={`Remove ${c.name}? It stops working at once.`}
                      >
                        Remove
                      </Act>
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p class="empty">
                None yet. Add one of the addresses below in Claude, Codex or another agent, and it
                will send you here to allow it.
              </p>
            )}
          </section>
          {open.length > 0 && (
            <>
              <section aria-labelledby="addresses">
                <h2 id="addresses">Addresses for agents</h2>
                <Table head={["Project", "MCP address"]}>
                  {open.map((project) => (
                    <tr>
                      <th scope="row">{project.name}</th>
                      <td>{project.resource}</td>
                    </tr>
                  ))}
                </Table>
              </section>
              <section aria-labelledby="key">
                <h2 id="key">Create a key</h2>
                <p>For scripts and agents that cannot open a browser.</p>
                <form method="post" class="stack">
                  <Field
                    label="Name"
                    name="name"
                    maxlength={60}
                    required
                    hint="So that you recognize it here."
                  />
                  <div class="field">
                    <label for="project">For</label>
                    <select id="project" name="project">
                      {open
                        .filter(({ kind }) => kind !== "gateway")
                        .map(({ id, name }) => (
                          <option value={id}>{name}</option>
                        ))}
                    </select>
                  </div>
                  <WorksFor organizations={mine} />
                  <fieldset>
                    <legend>It will be able to</legend>
                    {(["read", "write", "publish"] as const).map((scope) => (
                      <Permission scope={scope} checked={scope === "read"} />
                    ))}
                  </fieldset>
                  <button type="submit" name="do" value="key" class="main">
                    Create key
                  </button>
                </form>
              </section>
            </>
          )}
        </>
      ),
    });
  },
  actions: {
    async remove(visit, form) {
      await ask(visit.ctx, removeConnection(visit.person, form.get("id") ?? ""));
      return done(visit, "removed");
    },
    async key(visit, form) {
      const { ctx, person } = visit;
      const project = (await ask(ctx, projects())).find(({ id }) => id === form.get("project"));
      if (!project?.resource) throw new AccessError("invalid", "Choose what the key is for.");
      // Kit does what somebody chose on the consent page, and a key has no such choice.
      if (project.kind === "gateway")
        throw new AccessError(
          "invalid",
          `${project.name} needs somebody to choose products in a browser. Make a key for each product instead.`,
        );
      const key = await ask(
        ctx,
        createKey(person, {
          project,
          organization: form.get("organization") || null,
          scopes: form.getAll("scope"),
          name: form.get("name") ?? "",
        }),
      );
      return once(visit, {
        title: "Your new key",
        place: "agents",
        copies: [
          ["Key", key],
          ["Address", project.resource],
        ],
        children: (
          <p>
            Copy the key now, because it is not shown again. Send it as{" "}
            <strong>Authorization: Bearer</strong>.
          </p>
        ),
      });
    },
  },
};

/** Which project asks, for which other one, and where the person goes afterwards. */
async function readAsked({ ctx, url }: Visit) {
  const all = await ask(ctx, projects());
  const asked = (name: string) => url.searchParams.get(name) ?? "";
  const from = all.find(({ id }) => id === asked("project"));
  const to = all.find(({ resource }) => resource === asked("resource"));
  const back = URL.canParse(asked("return")) ? new URL(asked("return")) : null;
  // Anyone can write this link, so it leads nowhere but to the project that it names.
  if (!from || !to || from === to || back?.origin !== new URL(from.url).origin)
    throw new AccessError(
      "invalid",
      "This link is not complete. Go back and try again from there.",
    );
  return { from, to, back };
}

/** One project asks to work in another: Harness in Whiteboard, say. */
export const allowProject: PortalPage = {
  async view(visit) {
    const { ctx, person } = visit;
    const { from, to, back } = await readAsked(visit);
    const organizations = await ask(ctx, organizationsOf(person.id));
    const products =
      to.kind === "gateway" ? await ask(ctx, productChoices(person.id, organizations)) : undefined;
    return show(visit, {
      title: `Allow ${from.name} to use ${to.name}?`,
      place: "agents",
      formsLeadTo: back,
      children: (
        <form method="post" class="stack">
          <p>
            Agents in {from.name} will work in {to.name} on your behalf. You can end it at any time
            under Agents.
          </p>
          {products ? <Products choices={products} /> : <WorksFor organizations={organizations} />}
          <fieldset>
            <legend>It will be able to</legend>
            {to.scopes.map((scope) => (
              <Permission scope={scope} checked={!products || scope !== "publish"} />
            ))}
          </fieldset>
          <p class="quiet">
            Never more than you can do yourself. You are signed in as {person.email}.
          </p>
          <div class="row">
            <button type="submit" name="do" value="allow" class="main">
              Allow
            </button>
            <a class="button" href={back.href}>
              Cancel
            </a>
          </div>
        </form>
      ),
    });
  },
  actions: {
    async allow(visit, form) {
      const { from, to, back } = await readAsked(visit);
      await ask(
        visit.ctx,
        allow(visit.person, from, {
          ...{ project: to, stays: true },
          ...(to.kind === "gateway" && {
            targets: chosenProducts(form),
          }),
          organization: form.get("organization") || null,
          scopes: form.getAll("scope"),
        }),
      );
      return redirect(back.href);
    },
  },
};

async function signedOut({ ctx, person }: Visit) {
  await ask(ctx, signOutEverywhere(person.id));
  return Response.redirect(`${ctx.config.appOrigin}/signin`, 303);
}

export const account: PortalPage = {
  async view(visit) {
    const { person, ctx } = visit;
    return show(visit, {
      title: "Your account",
      place: "account",
      children: (
        <>
          <dl class="stack">
            <div>
              <dt class="quiet">Name</dt>
              <dd>{person.name}</dd>
            </div>
            <div>
              <dt class="quiet">Email</dt>
              <dd>
                {person.email}{" "}
                {!person.confirmed && (
                  <span class="tag outside">Nobody has confirmed it is yours</span>
                )}
              </dd>
            </div>
          </dl>
          {ctx.config.providers.length === 0 && !person.operator && (
            <section aria-labelledby="password">
              <h2 id="password">Change your password</h2>
              <form method="post" class="stack">
                <Field
                  label="Current password"
                  name="current"
                  type="password"
                  autocomplete="current-password"
                  required
                />
                <Field
                  label="New password"
                  name="password"
                  type="password"
                  autocomplete="new-password"
                  minlength={10}
                  maxlength={200}
                  required
                  hint="At least 10 characters. You will be signed out everywhere."
                />
                <button type="submit" name="do" value="password">
                  Change password
                </button>
              </form>
            </section>
          )}
          <section aria-labelledby="everywhere">
            <h2 id="everywhere">Sign out everywhere</h2>
            <p>
              Ends every session here and in all projects, also on this device. Your agents stay
              connected.
            </p>
            <Act action="sign-out" look="danger">
              Sign out everywhere
            </Act>
          </section>
        </>
      ),
    });
  },
  actions: {
    async password(visit, form) {
      const { ctx, person } = visit;
      await ask(ctx, changePassword(person, form.get("current") ?? "", form.get("password") ?? ""));
      return signedOut(visit);
    },
    "sign-out": signedOut,
  },
};
