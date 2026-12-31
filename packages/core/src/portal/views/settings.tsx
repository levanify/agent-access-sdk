/** What the admins of an organization decide. */
import type { OrganizationOpened } from "../../directory/types.ts";
import { Field } from "./layout.tsx";
import { insideOf, show, type Visit } from "./shared.tsx";

export function settingsPage(visit: Visit, organization: OrganizationOpened) {
  const { rules, memberLimit } = organization;
  return show(visit, {
    title: "Settings",
    place: "settings",
    inside: insideOf(organization),
    children: (
      <>
        <section aria-label="Name">
          <form method="post" class="row">
            <Field label="Name" name="name" value={organization.name} maxlength={100} required />
            <button type="submit" name="do" value="rename">
              Save name
            </button>
          </form>
        </section>
        <section aria-labelledby="sharing">
          <h2 id="sharing">Sharing</h2>
          <form method="post" class="stack">
            <div>
              <label class="choice">
                <input type="checkbox" name="outside" checked={rules.shareOutside} />
                <span>
                  People from outside
                  <small>Members may invite them to single items. They never become members.</small>
                </span>
              </label>
              <label class="choice">
                <input type="checkbox" name="public" checked={rules.sharePublicly} />
                <span>
                  Everyone on the internet
                  <small>Members may open an item to people who are not signed in.</small>
                </span>
              </label>
            </div>
            <p class="quiet">
              Turning one off also closes what is shared that way now, within a minute.
            </p>
            <button type="submit" name="do" value="rules">
              Save sharing
            </button>
          </form>
        </section>
        <section aria-labelledby="limit-title">
          <h2 id="limit-title">Spending</h2>
          <form method="post" class="row">
            <Field
              label="Most credits for each person in a month, or empty for no limit"
              name="limit"
              inputmode="decimal"
              value={memberLimit ?? ""}
            />
            <button type="submit" name="do" value="limit">
              Save limit
            </button>
          </form>
        </section>
      </>
    ),
  });
}
