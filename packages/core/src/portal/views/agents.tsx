/** The agents that somebody let in, and letting in another project. */

import { Products, WorksFor } from "../../auth/choices.tsx";
import type { Choice, Connection, OrganizationSummary, Project } from "../../directory/types.ts";
import { Field, Permission } from "./layout.tsx";
import { Act, once, show, Table, type Visit, When } from "./shared.tsx";

export function agentsPage(
  visit: Visit,
  page: {
    connections: Connection[];
    mine: OrganizationSummary[];
    all: Project[];
  },
) {
  const { connections, mine, all } = page;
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
}

export const keyPage = (visit: Visit, { key, address }: { key: string; address: string }) =>
  once(visit, {
    title: "Your new key",
    place: "agents",
    copies: [
      ["Key", key],
      ["Address", address],
    ],
    children: (
      <p>
        Copy the key now, because it is not shown again. Send it as{" "}
        <strong>Authorization: Bearer</strong>.
      </p>
    ),
  });

/** One project asks to work in another: Harness in Whiteboard, say. */
export function allowPage(
  visit: Visit,
  page: {
    from: Project;
    to: Project;
    back: URL;
    organizations: OrganizationSummary[];
    /** What Kit may use for this person. Undefined for any other project. */
    products: Choice[] | undefined;
  },
) {
  const { person } = visit;
  const { from, to, back, organizations, products } = page;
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
}
