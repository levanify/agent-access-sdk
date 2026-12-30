/**
 * Where a project learns who somebody is. It chooses one kind of `People` when it starts and asks it
 * the same questions whichever it is. None of them knows the project's items: they say who somebody is
 * and what they belong to, and the project decides what that person may open.
 */
import {
  type AccessSettings,
  connectAccess,
  type Directory,
  type Item,
  type Reaching,
} from "./access.ts";
import { createRecorder, type Recorder } from "./actions.ts";
import { createAgents } from "./agents.ts";
import { escaped, page } from "./browser.ts";
import {
  AccessError,
  type AgentIdentity,
  type Api,
  type Identity,
  type Pass,
  type Reachable,
  type Role,
  type Scope,
} from "./contracts.ts";
import { createSignIn } from "./sign-in.ts";

export interface People extends Directory, Recorder {
  /** Agent Access, one person who holds the owner key, or the app that this project is part of. */
  readonly kind: "access" | "me" | "host";
  /** Answers the pages for signing in and out, and tells agents how to. Null for anything else. */
  handle(request: Request): Promise<Response | null>;
  /**
   * Who sent this request. Null when nobody is signed in. For a connection that stays open, ask again
   * with the request that opened it, every ten seconds or so.
   */
  who(request: Request): Promise<Identity | null>;
  /** Sends the browser to sign in, and then back to where it was going. */
  ask(request: Request): Response;
  /** Which agent sent this request, or the answer that makes it sign in. */
  agent(request: Request): Promise<AgentIdentity | Response>;
  /** For work that goes on without a request. Null when there is no such person any more. */
  identity(person: string): Promise<Identity | null>;
  /** What somebody may do with an item, or null for nothing. `identity` is null for a visitor. */
  roleOf(item: Item, identity: Identity | null): Promise<Role | null>;
  /** What to show somebody who wants to connect an agent. */
  connecting(by: Identity): Promise<Connecting>;
  /** Null where work costs nothing. */
  readonly credits: Billing | null;
  /** Null where no other project knows the same people. */
  readonly passes: Passes | null;
}

export interface Connecting {
  /** The MCP address. */
  address: string;
  /** Where they see, allow and remove agents. Null when there is no such page. */
  page: string | null;
  /** Sent as `Authorization: Bearer`. Null when an agent signs in by itself. */
  key: string | null;
}

/** Holds credits before work that costs something, and takes what it came to. */
export interface Billing {
  reserve(input: Api["reserve"]["input"]): Promise<Api["reserve"]["output"]>;
  settle(input: Api["settle"]["input"]): Promise<Api["settle"]["output"]>;
}

/** Lets this project work in others on behalf of a person, such as an assistant that edits their boards. */
export interface Passes {
  /** The other projects, and which of them this person lets this one use. */
  reachable(person: string): Promise<Reachable[]>;
  /**
   * For the next request to that MCP address, or null when the person does not allow it. Ask before
   * every request: the same pass comes back for a minute, and lasts longer than that.
   */
  get(person: string, resource: string): Promise<Pass | null>;
  /** The page where the person allows it. It sends them back to `returnTo`, an address of this project. */
  page(resource: string, returnTo: string): string;
}

/** What every kind needs to know about the project. */
export interface ProjectOptions {
  /** Address of the project, such as https://boards.example.com. */
  origin: string;
  /** The full MCP address. Addresses below it work too. */
  resource: string;
  /** What agents can be allowed to do here. */
  scopes: readonly Scope[];
  /** Where the pages for signing in are. */
  path?: string | undefined;
  now?: (() => number) | undefined;
}

/** People, organizations and agents as Agent Access knows them. */
export function agentAccess(
  options: ProjectOptions & Reaching & { settings: AccessSettings },
): People {
  const { resource, scopes, now, waitUntil } = options;
  const access = connectAccess(options.settings, { now, fetch: options.fetch, waitUntil });
  const signIn = createSignIn({ access, origin: options.origin, path: options.path, now });
  const agents = createAgents({ access, resource, scopes });
  return {
    ...createRecorder(access, { waitUntil }),
    ...{ kind: "access", who: signIn.who, ask: signIn.ask, agent: agents.who },
    ...{ rules: access.rules, call: access.call, roleOf: access.roleOf },
    handle: (request) =>
      explained(async () => agents.metadata(request) ?? (await signIn.handle(request))),
    identity: (person) => access.identity(person),
    connecting: async () => ({
      address: resource,
      page: `${access.settings.url}/agents`,
      key: null,
    }),
    credits: {
      reserve: (input) => access.call("reserve", input),
      settle: (input) => access.call("settle", input),
    },
    passes: {
      reachable: (person) => access.call("reachable", { person }),
      get: access.pass,
      page: (resource, returnTo) =>
        `${access.settings.url}/agents/allow?${new URLSearchParams({
          ...{ project: access.settings.id, resource, return: returnTo },
        })}`,
    },
  };
}

/** Whoever comes here is a person in a browser, so what went wrong is a page. */
export async function explained(answer: () => Promise<Response | null>): Promise<Response | null> {
  try {
    return await answer();
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    return page(
      error.status,
      "That did not work",
      `<p role="alert">${escaped(error.message)}</p><p><a href="/">Go to the start page</a></p>`,
    );
  }
}
