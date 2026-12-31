/**
 * Where a project learns who somebody is. It chooses one kind of `People` when it starts and asks it
 * the same questions whichever it is. None of them knows the project's items: they say who somebody is
 * and what they belong to, and the project decides what that person may open.
 */
import { Context, Effect } from "effect";
import type { AgentIdentity, Api, Identity, Pass, Reachable, Role, Rules, Scope } from "../api.ts";
import type { Connecting, Item } from "../types.ts";
import { type Access, roleIn } from "./access.ts";
import { createAgents } from "./agents.ts";
import { escaped, page } from "./browser.ts";
import type { AccessFailure, Respond } from "./errors.ts";
import type { Recorder } from "./recorder.ts";
import { createSignIn } from "./sign-in.ts";

export type DirectoryOperation = "search" | "describe" | "members" | "invite";

/** The same as `call`, by the name of the operation. */
export type Operations = {
  readonly [Name in DirectoryOperation]: (
    input: Api[Name]["input"],
  ) => Effect.Effect<Api[Name]["output"], AccessFailure>;
};
/** Whom something can be shared with. */
export interface Directory {
  readonly rules: (organization: string) => Effect.Effect<Rules, AccessFailure>;
  readonly call: <Name extends DirectoryOperation>(
    operation: Name,
    input: Api[Name]["input"],
  ) => Effect.Effect<Api[Name]["output"], AccessFailure>;
}

/** Holds credits before work that costs something, and takes what it came to. */
export interface Billing {
  /** Refused with `no_credits`, `over_limit` or `already_paid`. */
  readonly reserve: (
    input: Api["reserve"]["input"],
  ) => Effect.Effect<Api["reserve"]["output"], AccessFailure>;
  readonly settle: (
    input: Api["settle"]["input"],
  ) => Effect.Effect<Api["settle"]["output"], AccessFailure>;
}

/** Lets this project work in others on behalf of a person, such as an assistant that edits their boards. */
export interface Passes {
  /** The other projects, and which of them this person lets this one use. */
  readonly reachable: (person: string) => Effect.Effect<Reachable[], AccessFailure>;
  /**
   * For the next request to that MCP address, or null when the person does not allow it. Ask before
   * every request: the same pass comes back for a minute, and lasts longer than that.
   */
  readonly get: (person: string, resource: string) => Effect.Effect<Pass | null, AccessFailure>;
  /** The page where the person allows it. It sends them back to `returnTo`, an address of this project. */
  readonly page: (resource: string, returnTo: string) => string;
}

export interface PeopleShape extends Directory, Recorder {
  /** Agent Access, one person who holds the owner key, or the app that this project is part of. */
  readonly kind: "access" | "me" | "host";
  /** What agents can be allowed to do here. A person may do all of it. */
  readonly scopes: readonly Scope[];
  /**
   * Answers the pages for signing in and out, and tells agents how to. Null for anything else. What goes
   * wrong is a page too.
   */
  readonly handle: (request: Request) => Effect.Effect<Response | null>;
  /**
   * Who sent this request. Null when nobody is signed in. For a connection that stays open, ask again
   * with the request that opened it, every ten seconds or so.
   */
  readonly who: (request: Request) => Effect.Effect<Identity | null, AccessFailure>;
  /** Sends the browser to sign in, and then back to where it was going. */
  readonly ask: (request: Request) => Response;
  /** Which agent sent this request. `Respond` has the answer that makes it sign in. */
  readonly agent: (request: Request) => Effect.Effect<AgentIdentity, AccessFailure | Respond>;
  /** For work that goes on without a request. Null when there is no such person any more. */
  readonly identity: (person: string) => Effect.Effect<Identity | null, AccessFailure>;
  /** What somebody may do with an item, or null for nothing. `identity` is null for a visitor. */
  readonly roleOf: (
    item: Item,
    identity: Identity | null,
  ) => Effect.Effect<Role | null, AccessFailure>;
  /** What to show somebody who wants to connect an agent. */
  readonly connecting: (by: Identity) => Effect.Effect<Connecting, AccessFailure>;
  /** Null where work costs nothing. */
  readonly credits: Billing | null;
  /** Null where no other project knows the same people. */
  readonly passes: Passes | null;
}

/** Its layers are in `layers.ts`, one for each kind. */
export class People extends Context.Service<People, PeopleShape>()("@agent-access/client/People") {}

/** What every kind needs to know about the project. */
export interface Project {
  /** Address of the project, such as https://boards.example.com. */
  readonly origin: string;
  /** The full MCP address. Addresses below it work too. */
  readonly resource: string;
  /** What agents can be allowed to do here. */
  readonly scopes: readonly Scope[];
  /** Where the pages for signing in are. `/access` when it is not said. */
  readonly path?: string | undefined;
}
export const PATH = "/access";

/** People, organizations and agents as Agent Access knows them. */
export function agentAccess(
  access: Access["Service"],
  recorder: Recorder,
  options: Project,
): PeopleShape {
  const { resource, scopes, origin, path = PATH } = options;
  const { url, id } = access.connection;
  const signIn = createSignIn({ access, origin, path });
  const agent = (token: string) => access.call("agent", { token });
  const agents = createAgents({ agent, issuer: url, resource, scopes });
  return {
    ...{ kind: "access", scopes, record: recorder.record, recorded: recorder.recorded },
    ...{ who: signIn.who, ask: signIn.ask, agent: agents.who },
    ...{ rules: access.rules, call: access.call, identity: access.identity },
    roleOf: (item, identity) => roleIn(access.rules, item, identity),
    handle: (request) =>
      explained(
        Effect.suspend(() => {
          const metadata = agents.metadata(request);
          return metadata ? Effect.succeed(metadata) : signIn.handle(request);
        }),
      ),
    connecting: () => Effect.succeed({ address: resource, page: `${url}/agents`, key: null }),
    credits: {
      reserve: (input) => access.call("reserve", input),
      settle: (input) => access.call("settle", input),
    },
    passes: {
      reachable: (person) => access.call("reachable", { person }),
      get: access.pass,
      page: (resource, returnTo) =>
        `${url}/agents/allow?${new URLSearchParams({
          ...{ project: id, resource, return: returnTo },
        })}`,
    },
  };
}

/** Whoever comes here is a person in a browser, so what went wrong is a page. */
export const explained = (
  answer: Effect.Effect<Response | null, AccessFailure>,
): Effect.Effect<Response | null> =>
  Effect.catch(answer, (error) =>
    Effect.succeed(
      page(
        error.status,
        "That did not work",
        `<p role="alert">${escaped(error.message)}</p><p><a href="/">Go to the start page</a></p>`,
      ),
    ),
  );
