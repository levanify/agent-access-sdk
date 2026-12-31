/** The portal: pages for people, rendered on the server. Works without JavaScript. */
import type { AccessFailure } from "@agent-access/client/effect";
import { Effect } from "effect";
import { messagePage } from "../auth/pages.tsx";
import { currentPerson } from "../auth/sign-in.ts";
import { refused } from "../errors.ts";
import { Settings } from "../host.ts";
import { readForm } from "../http/form.ts";
import { redirect } from "../http/respond.ts";
import { organizationPages } from "./organization.tsx";
import { done, type PortalPage } from "./page.ts";
import type { OrganizationPlace, Visit } from "./shown.ts";
import { accountPage } from "./views/account.tsx";
import { agentsPage, allowPage, keyPage } from "./views/agents.tsx";
import { homePage } from "./views/home.tsx";
import { organizationPath } from "./views/layout.tsx";
import { everybodyPage, linkPage, organizationsPage, projectsPage } from "./views/server.tsx";
import * as personal from "./work/personal.ts";
import * as server from "./work/server.ts";

const signedOut = (visit: Visit) => Response.redirect(`${visit.appOrigin}/signin`, 303);

export const PAGES: Record<string, PortalPage> = {
  "/": {
    view: (visit) => Effect.map(personal.home(visit.person), (page) => homePage(visit, page)),
    actions: {
      create: (visit, form) =>
        Effect.map(personal.newOrganization(visit.person, form), (id) =>
          done(visit, "created", organizationPath(id, "overview")),
        ),
    },
  },
  "/agents": {
    view: (visit) => Effect.map(personal.agents(visit.person), (page) => agentsPage(visit, page)),
    actions: {
      remove: (visit, form) =>
        Effect.as(personal.removeAgent(visit.person, form), done(visit, "removed")),
      key: (visit, form) =>
        Effect.map(personal.newKey(visit.person, form), (made) => keyPage(visit, made)),
    },
  },
  "/agents/allow": {
    view: (visit) =>
      Effect.map(personal.askedToAllow(visit.person, visit.url.searchParams), (page) =>
        allowPage(visit, page),
      ),
    actions: {
      allow: ({ person, url }, form) =>
        Effect.map(personal.allowProject(person, url.searchParams, form), (address) =>
          redirect(address),
        ),
    },
  },
  "/account": {
    view: (visit) => Effect.map(personal.account, (page) => accountPage(visit, page)),
    actions: {
      password: (visit, form) =>
        Effect.map(personal.newPassword(visit.person, form), () => signedOut(visit)),
      "sign-out": (visit) => Effect.map(personal.signOut(visit.person), () => signedOut(visit)),
    },
  },
  "/server/organizations": {
    view: (visit) =>
      Effect.map(server.organizations(visit.person), (page) => organizationsPage(visit, page)),
    actions: {
      credits: (visit, form) =>
        Effect.as(server.giveCredits(visit.person, form), done(visit, "credits-added")),
      unlimited: (visit, form) =>
        Effect.as(server.limitCredits(visit.person, form, true), done(visit, "saved")),
      limited: (visit, form) =>
        Effect.as(server.limitCredits(visit.person, form, false), done(visit, "saved")),
    },
  },
  "/server/people": {
    view: (visit) => Effect.map(server.people(visit.person), (page) => everybodyPage(visit, page)),
    actions: {
      remove: (visit, form) => Effect.as(server.remove(visit.person, form), done(visit, "removed")),
      link: (visit, form) =>
        Effect.map(server.signInLink(visit.person, form), (link) => linkPage(visit, link)),
    },
  },
  "/server/projects": {
    view: (visit) => Effect.map(server.projects(visit.person), (all) => projectsPage(visit, all)),
    actions: {
      disconnect: (visit, form) =>
        Effect.as(server.disconnect(visit.person, form), done(visit, "removed")),
      standard: (visit, form) =>
        Effect.as(server.giveToNew(visit.person, form), done(visit, "saved")),
      end: (visit, form) => Effect.as(server.notForNew(visit.person, form), done(visit, "saved")),
    },
  },
};

const isPlace = (place: string): place is OrganizationPlace =>
  Object.hasOwn(organizationPages, place);
function pageAt(path: string): PortalPage | null {
  if (Object.hasOwn(PAGES, path)) return PAGES[path] ?? null;
  const [, id, place = "overview"] = /^\/organizations\/([^/]+)(?:\/([a-z]+))?$/.exec(path) ?? [];
  return id && isPlace(place) ? organizationPages[place](id) : null;
}

/** What it answers for somebody who is signed in. */
const answer = Effect.fnUntraced(function* (page: PortalPage, request: Request, visit: Visit) {
  if (request.method === "GET" || request.method === "HEAD") return yield* page.view(visit);
  const { actions } = page;
  if (request.method !== "POST" || !actions)
    return new Response(null, {
      status: 405,
      headers: { Allow: actions ? "GET, POST" : "GET" },
    });
  const form = yield* readForm(request);
  const name = form.get("do") ?? "";
  const act = Object.hasOwn(actions, name) ? actions[name] : undefined;
  const again = ({ message, status }: AccessFailure) =>
    page.view({ ...visit, problem: { text: message, status } });
  return yield* (
    act ? act(visit, form) : Effect.fail(refused("invalid", "This page has changed. Reload it."))
  ).pipe(Effect.catchTags({ AccessRefused: again, AccessUnreachable: again }));
});

const broken = ({ message, status }: AccessFailure) =>
  Effect.succeed(messagePage(status, "That did not work", message));

export const portal = Effect.fn("portal")(function* (request: Request) {
  const { appOrigin } = yield* Settings;
  const url = new URL(request.url);
  const page = pageAt(url.pathname);
  if (!page) return messagePage(404, "Not found", "There is no page at this address.");
  const person = yield* currentPerson(request);
  if (!person)
    return redirect(`${appOrigin}/signin?return=${encodeURIComponent(url.pathname + url.search)}`);
  return yield* answer(page, request, { appOrigin, url, person }).pipe(
    Effect.catchTags({ AccessRefused: broken, AccessUnreachable: broken }),
  );
});
