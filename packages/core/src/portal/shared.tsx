import { AccessError, type OrganizationRole } from "@agent-access/client";
import type { Child } from "hono/jsx";
import { redirect } from "../auth/request.ts";
import type { Organization } from "../directory/organizations.ts";
import type { Account } from "../directory/people.ts";
import type { Context } from "../ports.ts";
import { Copy, htmlPage, type Inside, type Place, Problem } from "./layout.tsx";

export interface Visit {
  ctx: Context;
  url: URL;
  person: Account;
  /** Why the form that was just sent did not work. The page is shown again with it. */
  problem?: { text: string; status: number } | undefined;
}

export const unknownAction = () => new AccessError("invalid", "This page has changed. Reload it.");

export const insideOf = ({
  id,
  name,
  role,
}: Organization & { role: OrganizationRole }): Inside => ({ id, name, admin: role === "admin" });

export interface PortalPage {
  view(visit: Visit): Promise<Response>;
  /** Answers with a redirect, or directly when it shows a link or key this once. */
  act?(visit: Visit, action: string, form: URLSearchParams): Promise<Response>;
}

/** Messages after a redirect. The address carries only the key, so nobody can put words here. */
const DONE = {
  saved: "Saved.",
  removed: "Removed.",
  created: "Created.",
  left: "You left the organization.",
  "signed-out": "Signed out everywhere else. Projects notice within a minute.",
  "credits-added": "Credits added.",
  paid: "Thank you. The credits appear here once the payment is confirmed, usually within a minute.",
} as const;

export const done = (visit: Visit, message: keyof typeof DONE, path = visit.url.pathname) =>
  redirect(`${visit.ctx.config.appOrigin}${path}?done=${message}`);

export function show(
  visit: Visit,
  page: {
    title: string;
    heading?: Child;
    place: Place;
    inside?: Inside | undefined;
    children: Child;
    formsLeadTo?: URL;
  },
): Promise<Response> {
  const key = visit.url.searchParams.get("done") ?? "";
  const { title, heading, place, inside, children, formsLeadTo } = page;
  return htmlPage(
    {
      title: inside ? `${title} | ${inside.name}` : title,
      person: visit.person,
      place,
      inside,
      children: (
        <>
          <h1>{heading ?? title}</h1>
          {visit.problem ? (
            <Problem text={visit.problem.text} />
          ) : (
            Object.hasOwn(DONE, key) && (
              <p class="flash" role="status">
                {DONE[key as keyof typeof DONE]}
              </p>
            )
          )}
          {children}
        </>
      ),
    },
    { status: visit.problem?.status, formsLeadTo },
  );
}

/** Answers a form directly, without a redirect, so that a new link or key never sits in an address. */
export function once(
  visit: Visit,
  page: {
    title: string;
    place: Place;
    inside?: Inside | undefined;
    copies: [string, string][];
    children: Child;
  },
): Promise<Response> {
  return show(
    { ...visit, problem: undefined },
    {
      ...page,
      children: (
        <div class="stack" data-once>
          {page.copies.map(([label, text]) => (
            <>
              <h2>{label}</h2>
              <Copy text={text} label={label.toLowerCase()} />
            </>
          ))}
          <div>{page.children}</div>
          <a class="button main" href={visit.url.pathname}>
            Done
          </a>
        </div>
      ),
    },
  );
}

/** One button that posts to this page. `confirm` is asked first when JavaScript is available. */
export function Act({
  action,
  values = {},
  look,
  confirm,
  label,
  children,
}: {
  action: string;
  values?: Record<string, string>;
  look?: "main" | "danger" | "text";
  confirm?: string;
  /** For screen readers, when the visible words repeat down a list. */
  label?: string;
  children: Child;
}) {
  return (
    <form method="post">
      {Object.entries(values).map(([name, value]) => (
        <input type="hidden" name={name} value={value} />
      ))}
      <button
        type="submit"
        name="do"
        value={action}
        class={look}
        data-confirm={confirm}
        aria-label={label}
      >
        {children}
      </button>
    </form>
  );
}

export function Table({
  head,
  children,
}: {
  head: (string | { number: string })[];
  children: Child;
}) {
  return (
    <div class="scroll">
      <table>
        <thead>
          <tr>
            {head.map((cell) =>
              typeof cell === "string" ? (
                <th scope="col">{cell}</th>
              ) : (
                <th scope="col" class="number">
                  {cell.number}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const DATE = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const MOMENT = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
export const When = ({ at, exact }: { at: string; exact?: boolean }) => (
  <time datetime={at}>
    {(exact ? MOMENT : DATE).format(new Date(at))}
    {exact && " UTC"}
  </time>
);
const NUMBER = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
export const amount = (credits: number) => NUMBER.format(credits);

export const readAmount = (text: string | null) => {
  const value = text?.trim().replaceAll(",", "");
  return value ? Number(value) : null;
};
