/** The pages of one organization. Members see most of them, and only admins can change anything. */
import { Effect } from "effect";
import { redirect } from "../http/respond.ts";
import { done, type PortalPage } from "./page.ts";
import type { OrganizationPlace } from "./shown.ts";
import { actionsPage } from "./views/actions.tsx";
import { activityPage } from "./views/activity.tsx";
import { groupsPage } from "./views/groups.tsx";
import { overviewPage } from "./views/overview.tsx";
import { invitedPage, peoplePage } from "./views/people.tsx";
import { productsPage } from "./views/products.tsx";
import { settingsPage } from "./views/settings.tsx";
import { usagePage } from "./views/usage.tsx";
import * as work from "./work/organization.ts";
import { addProduct, endProduct, products } from "./work/products.ts";

export const organizationPages: Record<OrganizationPlace, (id: string) => PortalPage> = {
  overview: (id) => ({
    view: (visit) =>
      Effect.map(work.overview(visit.person, id), (page) => overviewPage(visit, page)),
    actions: {
      leave: (visit) => Effect.as(work.leave(visit.person, id), done(visit, "left", "/")),
    },
  }),
  people: (id) => ({
    view: (visit) => Effect.map(work.people(visit.person, id), (page) => peoplePage(visit, page)),
    actions: {
      invite: (visit, form) =>
        Effect.map(work.invite(visit.person, id, form), (made) => invitedPage(visit, made)),
      role: (visit, form) =>
        Effect.as(work.changeRole(visit.person, id, form), done(visit, "saved")),
      remove: (visit, form) =>
        Effect.map(work.remove(visit.person, id, form), (themselves) =>
          done(visit, "removed", themselves ? "/" : undefined),
        ),
      withdraw: (visit, form) =>
        Effect.as(work.withdraw(visit.person, id, form), done(visit, "removed")),
    },
  }),
  groups: (id) => ({
    view: (visit) => Effect.map(work.groupsOf(visit.person, id), (page) => groupsPage(visit, page)),
    actions: {
      create: (visit, form) =>
        Effect.as(work.newGroup(visit.person, id, form), done(visit, "created")),
      delete: (visit, form) =>
        Effect.as(work.deleteGroup(visit.person, id, form), done(visit, "removed")),
      "put-in": (visit, form) =>
        Effect.as(work.putIn(visit.person, id, form), done(visit, "saved")),
      "take-out": (visit, form) =>
        Effect.as(work.takeOut(visit.person, id, form), done(visit, "removed")),
    },
  }),
  usage: (id) => ({
    view: (visit) => Effect.map(work.usage(visit.person, id), (page) => usagePage(visit, page)),
    actions: {
      buy: ({ person }, form) =>
        Effect.map(work.buy(person, id, form), (address) => redirect(address)),
    },
  }),
  products: (id) => ({
    view: (visit) => Effect.map(products(visit.person, id), (page) => productsPage(visit, page)),
    actions: {
      permit: (visit, form) => Effect.as(addProduct(visit.person, id, form), done(visit, "saved")),
      end: (visit, form) => Effect.as(endProduct(visit.person, id, form), done(visit, "removed")),
    },
  }),
  actions: (id) => ({
    view: (visit) =>
      Effect.map(
        work.agentActions(visit.person, id, visit.url.searchParams.get("show") === "trouble"),
        (page) => actionsPage(visit, page),
      ),
  }),
  settings: (id) => ({
    view: (visit) =>
      Effect.map(work.settings(visit.person, id), (page) => settingsPage(visit, page)),
    actions: {
      rename: (visit, form) =>
        Effect.as(work.changeName(visit.person, id, form), done(visit, "saved")),
      rules: (visit, form) =>
        Effect.as(work.changeRules(visit.person, id, form), done(visit, "saved")),
      limit: (visit, form) =>
        Effect.as(work.changeLimit(visit.person, id, form), done(visit, "saved")),
    },
  }),
  activity: (id) => ({
    view: (visit) =>
      Effect.map(work.activity(visit.person, id), (page) => activityPage(visit, page)),
  }),
};
