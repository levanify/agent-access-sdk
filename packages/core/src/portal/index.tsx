/** The portal: pages for people, rendered on the server. Works without JavaScript. */
import { AccessError } from "@agent-access/client";
import type { Auth } from "../auth/index.ts";
import { messagePage } from "../auth/pages.tsx";
import { readForm, redirect } from "../auth/request.ts";
import type { Context } from "../ports.ts";
import type { OrganizationPlace } from "./layout.tsx";
import { organizationPages } from "./organization.tsx";
import { account, agents, allowProject, home } from "./personal.tsx";
import { serverOrganizations, serverPeople, serverProjects } from "./server.tsx";
import type { PortalPage, Visit } from "./shared.tsx";

export const PAGES: Record<string, PortalPage> = {
  "/": home,
  "/agents": agents,
  "/agents/allow": allowProject,
  "/account": account,
  "/server/organizations": serverOrganizations,
  "/server/people": serverPeople,
  "/server/projects": serverProjects,
};

function pageAt(path: string): PortalPage | null {
  if (Object.hasOwn(PAGES, path)) return PAGES[path] ?? null;
  const [, id, place = "overview"] = /^\/organizations\/([^/]+)(?:\/([a-z]+))?$/.exec(path) ?? [];
  if (!id || !Object.hasOwn(organizationPages, place)) return null;
  return organizationPages[place as OrganizationPlace](id);
}

export async function portal(ctx: Context, auth: Auth, request: Request): Promise<Response> {
  const { appOrigin } = ctx.config;
  const url = new URL(request.url);
  const page = pageAt(url.pathname);
  if (!page) return messagePage(404, "Not found", "There is no page at this address.");
  const person = await auth.currentPerson(request);
  if (!person)
    return redirect(`${appOrigin}/signin?return=${encodeURIComponent(url.pathname + url.search)}`);
  const visit: Visit = { ctx, url, person };
  try {
    if (request.method === "GET" || request.method === "HEAD") return await page.view(visit);
    const { actions } = page;
    if (request.method !== "POST" || !actions)
      return new Response(null, {
        status: 405,
        headers: { Allow: actions ? "GET, POST" : "GET" },
      });
    const form = await readForm(request, appOrigin);
    try {
      const name = form.get("do") ?? "";
      const act = Object.hasOwn(actions, name) ? actions[name] : undefined;
      if (!act) throw new AccessError("invalid", "This page has changed. Reload it.");
      return await act(visit, form);
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return await page.view({ ...visit, problem: { text: error.message, status: error.status } });
    }
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    return messagePage(error.status, "That did not work", error.message);
  }
}
