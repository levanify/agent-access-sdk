/** What somebody can change about their own account. */
import { Field } from "./layout.tsx";
import { Act, show, type Visit } from "./shared.tsx";

export function accountPage(visit: Visit, { passwords }: { passwords: boolean }) {
  const { person } = visit;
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
        {passwords && !person.operator && (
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
}
