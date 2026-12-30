import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { AgentScope } from "../auth/server.ts";
import type { Account } from "../directory/people.ts";
import { STYLES } from "./styles.ts";

export type Place =
  | "home"
  | "agents"
  | "account"
  | "server/organizations"
  | "server/people"
  | "server/projects"
  | OrganizationPlace;
export type OrganizationPlace =
  "overview" | "people" | "groups" | "usage" | "products" | "actions" | "settings" | "activity";

/** The organization that a page is about, for the navigation. */
export interface Inside {
  id: string;
  name: string;
  admin: boolean;
}

interface PageProps {
  title: string;
  /** Null on pages for people who are not signed in: one short column without navigation. */
  person: Account | null;
  /** The same nonce as in the Content-Security-Policy header. */
  nonce: string;
  place?: Place | undefined;
  inside?: Inside | undefined;
  children?: Child;
}

/** Enhancements only. Every form and every text to copy works without this script. */
const SCRIPT = `
for (const button of document.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const source = button.parentElement.querySelector("pre");
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren(source);
      button.textContent = "Selected";
    }
    setTimeout(() => { button.textContent = "Copy"; }, 2000);
  });
}
const dialog = document.querySelector("dialog");
let waiting;
document.addEventListener("submit", (event) => {
  const text = event.submitter?.dataset.confirm;
  if (!text || waiting === event.submitter) return;
  event.preventDefault();
  waiting = event.submitter;
  dialog.querySelector("p").textContent = text;
  dialog.querySelector("[value=yes]").textContent = waiting.textContent;
  dialog.returnValue = "";
  dialog.showModal();
});
dialog.addEventListener("close", () => {
  if (dialog.returnValue === "yes") waiting.form.requestSubmit(waiting);
  waiting = undefined;
});
// A page that answers a form directly shows something once. Reloading it must not send the form again.
if (document.querySelector("[data-once]")) history.replaceState(null, "", location.href);
`;

const ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#1c2233"/><path d="M7 5h10v14l-5-3-5 3z" fill="none" stroke="#e0b252" stroke-width="2"/></svg>`,
  );
const Mark = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 3h14v18l-7-4-7 4z" />
    <circle cx="12" cy="8" r="1.5" />
  </svg>
);

const ORGANIZATION_LINKS: [OrganizationPlace, string, "admin" | "all"][] = [
  ["overview", "Overview", "all"],
  ["people", "People", "all"],
  ["groups", "Groups", "all"],
  ["usage", "Usage", "all"],
  ["products", "Products", "admin"],
  ["actions", "Agent actions", "admin"],
  ["settings", "Settings", "admin"],
  ["activity", "Activity", "admin"],
];
export const organizationPath = (id: string, place: OrganizationPlace) =>
  `/organizations/${id}${place === "overview" ? "" : `/${place}`}`;

function Navigation({
  person,
  place,
  inside,
}: {
  person: Account;
  place?: Place | undefined;
  inside?: Inside | undefined;
}) {
  const link = (to: Place, href: string, label: string) => (
    <a class="item" href={href} aria-current={to === place ? "page" : undefined}>
      {label}
    </a>
  );
  return (
    <header class="side">
      <a class="brand" href="/">
        <Mark />
        Agent Access
      </a>
      <nav aria-label="Main">
        <div>
          {link("home", "/", "Home")}
          {link("agents", "/agents", "Your agents")}
          {link("account", "/account", "Your account")}
        </div>
        {inside && (
          <div class="sub">
            <h2>{inside.name}</h2>
            {ORGANIZATION_LINKS.filter(([, , who]) => who === "all" || inside.admin).map(
              ([to, label]) => link(to, organizationPath(inside.id, to), label),
            )}
          </div>
        )}
        {person.operator && (
          <div class="sub">
            <h2>This server</h2>
            {link("server/organizations", "/server/organizations", "Organizations")}
            {link("server/people", "/server/people", "People")}
            {link("server/projects", "/server/projects", "Projects")}
          </div>
        )}
      </nav>
      <form method="post" action="/signout">
        <small>{person.email}</small>
        <button type="submit" class="text">
          Sign out
        </button>
      </form>
    </header>
  );
}

function Page({ title, person, nonce, place, inside, children }: PageProps) {
  return (
    <>
      {raw("<!doctype html>")}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>{`${title} | Agent Access`}</title>
          <link rel="icon" href={ICON} />
          <style nonce={nonce}>{raw(STYLES)}</style>
        </head>
        <body>
          <a class="skip" href="#content">
            Skip to content
          </a>
          <div class={person ? "frame" : "plain"}>
            {person && <Navigation person={person} place={place} inside={inside} />}
            <main id="content" class={person ? undefined : "narrow"}>
              {children}
            </main>
          </div>
          <dialog aria-labelledby="confirm-text">
            <form method="dialog">
              <p id="confirm-text" />
              <div class="row">
                <button type="submit" value="yes" class="main">
                  Continue
                </button>
                <button type="submit" value="no">
                  Cancel
                </button>
              </div>
            </form>
          </dialog>
          <script nonce={nonce}>{raw(SCRIPT)}</script>
        </body>
      </html>
    </>
  );
}

/**
 * Where a form may end up besides here. Chrome checks `form-action` against every redirect that
 * follows, and signing in ends at the project. CSP cannot name an IPv6 host, so for [::1] only the
 * scheme is given.
 */
export function formTarget(url: URL): string | null {
  const web = /^https?:$/.test(url.protocol);
  const target = !web ? url.protocol : url.hostname.startsWith("[") ? "http:" : url.origin;
  return /^[a-z0-9.:/+-]+$/.test(target) ? target : null;
}

/** Render a page to a response. Takes everything `Page` does except the nonce. */
export async function htmlPage(
  props: Omit<PageProps, "nonce">,
  init: { status?: number | undefined; formsLeadTo?: URL | null | undefined } = {},
): Promise<Response> {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const target = init.formsLeadTo ? formTarget(init.formsLeadTo) : null;
  const body = await (<Page {...props} nonce={nonce} />).toString();
  return new Response(body, {
    status: init.status ?? 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "img-src data:",
        `form-action 'self'${target ? ` ${target}` : ""}`,
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
      "X-Content-Type-Options": "nosniff",
      // Not `no-referrer`: browsers would then send `Origin: null` with our own forms.
      "Referrer-Policy": "same-origin",
    },
  });
}

/** A label, its input and an optional hint. Extra props go to the input. */
export function Field({
  label,
  hint,
  name,
  id = name,
  ...input
}: {
  label: string;
  hint?: string;
  name: string;
  id?: string;
  [attribute: string]: unknown;
}) {
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <input
        id={id}
        name={name}
        type="text"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
      />
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}

export const Problem = ({ text }: { text: string | undefined }) =>
  text ? (
    <p class="failed" role="alert">
      {text}
    </p>
  ) : null;

/** Text meant to be pasted elsewhere. */
export function Copy({ text, label }: { text: string; label: string }) {
  return (
    <div class="copy">
      <pre>{text}</pre>
      <button type="button" data-copy hidden aria-label={`Copy ${label}`}>
        Copy
      </button>
    </div>
  );
}

/** What each permission really allows, for whoever is asked to give it. */
const PERMISSIONS: Record<AgentScope, { label: string; hint: string }> = {
  read: { label: "Read", hint: "See what you can see." },
  write: { label: "Write", hint: "Create and change what you can change." },
  publish: { label: "Publish", hint: "Put things live, where others see them." },
  offline_access: {
    label: "Stay connected",
    hint: "Keep working without asking again, until you remove it.",
  },
};

export function Permission({ scope, checked }: { scope: AgentScope; checked: boolean }) {
  const { label, hint } = PERMISSIONS[scope];
  return (
    <label class="choice">
      <input type="checkbox" name="scope" value={scope} checked={checked} />
      <span>
        {label}
        <small>{hint}</small>
      </span>
    </label>
  );
}
