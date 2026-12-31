/** What the server decided to show, before it is drawn. */
import type { Child } from "@agent-kit/product/html/jsx-runtime";
import type { Account } from "../directory/types.ts";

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

/** A page that waits to be drawn. */
export interface Shown {
  page: {
    title: string;
    /** Null on pages for people who are not signed in: one short column without navigation. */
    person: Account | null;
    place?: Place | undefined;
    inside?: Inside | undefined;
    children?: Child;
  };
  status: number;
  /** To send with the page. */
  cookies?: string[];
  /** Where a form on it may end up besides here. */
  formsLeadTo: URL | null;
}

/** Somebody at a page of the portal. */
export interface Visit {
  appOrigin: string;
  url: URL;
  person: Account;
  /** Why the form that was just sent did not work. The page is shown again with it. */
  problem?: { text: string; status: number } | undefined;
}
