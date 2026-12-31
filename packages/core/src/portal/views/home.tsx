/** Where everybody starts. */
import type { OrganizationSummary, Project } from "../../directory/types.ts";
import { Field, organizationPath } from "./layout.tsx";
import { amount, show, type Visit } from "./shared.tsx";

export function homePage(
  visit: Visit,
  page: {
    mine: OrganizationSummary[];
    connected: Project[];
    /** Make an organization. */
    may: boolean;
  },
) {
  const { person } = visit;
  const { mine, connected, may } = page;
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
}
