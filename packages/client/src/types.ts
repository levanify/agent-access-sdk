/** What a project gives to this package and gets from it, as promises. What Agent Access says is in `api.ts`. */
import type {
  AgentIdentity,
  Api,
  Identity,
  Listed,
  Operation,
  OrganizationRole,
  Outcome,
  Pass,
  Principal,
  Reachable,
  Role,
  Rules,
  Scope,
} from "./api.ts";

export interface Share {
  principal: Principal;
  role: Role;
}

export interface Item {
  organization: string | null;
  shares: readonly Share[];
}

export interface AccessSettings {
  /** Address of Agent Access, such as https://access.example.com. */
  url: string;
  /** From the command `agent-access connect`. */
  id: string;
  secret: string;
}

/** Whom something can be shared with. Every kind of `People` has one. */
export interface Directory {
  rules(organization: string): Promise<Rules>;
  call<Name extends "search" | "describe" | "members" | "invite">(
    operation: Name,
    input: Api[Name]["input"],
  ): Promise<Api[Name]["output"]>;
}

export interface Access extends Directory {
  readonly settings: AccessSettings;
  /** Null when there is no such person any more. `fresh` asks again now. */
  identity(person: string, options?: { fresh?: boolean }): Promise<Identity | null>;
  /**
   * What somebody may do with an item, or null for nothing. `identity` is null for a visitor who is
   * not signed in.
   */
  roleOf(item: Item, identity: Identity | null): Promise<Role | null>;
  /** Null when the person does not allow it. */
  pass(person: string, resource: string): Promise<Pass | null>;
  /** Everything else, asked anew each time. `signal` ends it. */
  call<Name extends Exclude<Operation, "identity" | "rules" | "pass">>(
    operation: Name,
    input: Api[Name]["input"],
    options?: { signal?: AbortSignal },
  ): Promise<Api[Name]["output"]>;
  /** A request to its other pages. Fails with an `AccessError` when it cannot be reached. */
  fetch(path: string, init: RequestInit): Promise<Response>;
}

/** How it reaches Agent Access. */
export interface Reaching {
  fetch?: typeof fetch | undefined;
  /**
   * For hosts that drop what a request began when it ends, such as Cloudflare Workers: give the
   * `waitUntil` of `cloudflare:workers`. One question answers all requests that ask it at that moment,
   * so without this they could wait for one that was dropped.
   */
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

/** What a project says about one call. The rest is known from who called. */
export interface Done {
  /** The name of the tool. */
  action: string;
  outcome: Outcome;
  /** From `traceOf(request)`. */
  trace?: string | null | undefined;
  /** The id of what it was about. Never a title or anything else that somebody wrote. */
  item?: string | null | undefined;
  ms?: number | undefined;
  /** Only the gateway says this. */
  product?: string | undefined;
}

export interface Recorder {
  /** Call it for each tool that an agent used, however that ended. Returns at once. */
  record(agent: AgentIdentity, done: Done): void;
  /**
   * When everything until now was sent or given up, after five seconds at most. For a server that stops:
   * nothing goes on after it.
   */
  recorded(): Promise<void>;
}

export interface Agents {
  /** Answers `/.well-known/oauth-protected-resource…`, where agents learn how to sign in. */
  metadata(request: Request): Response | null;
  /** Who sent this request, or the answer that makes an agent sign in. */
  who(request: Request): Promise<AgentIdentity | Response>;
}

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

export interface HostOrganization {
  id: string;
  name: string;
  /** `member` when it is not said. */
  role?: OrganizationRole;
  /** The person's groups in it. Their ids are used by no other organization. */
  groups?: readonly string[];
}

/** What the app says about somebody. */
export interface HostPerson {
  /** The app's own id for them. Letters, digits and `_ - . @ |`. */
  id: string;
  name: string;
  /** Only an address that the app has confirmed. */
  email?: string;
  organizations?: readonly HostOrganization[];
  /** The message is for an agent that acts for this person in one organization, and not for them. */
  agent?: { id: string; name: string; scopes: readonly Scope[]; organization: string | null };
}

/**
 * Whether the change may still be made to these shares. Throws an `AccessError` when it may not: it would
 * take away the last owner, or whoever makes it lost their own role meanwhile.
 */
export type Check = (shares: readonly Share[]) => void;

export interface SharedItem {
  name: string;
  /** Full address, for whoever is invited to it. */
  url: string;
  /** The organization it belongs to. Something of one person alone cannot be shared. */
  organization: string;
  /** What this person may give and take away, weakest first. Empty when they may only look. */
  roles: readonly Role[];
  /** Shown before somebody new gets in, such as "They can read all 3,587 documents in it." */
  warning?: string | undefined;
  /**
   * False for something that is never open to people who are not signed in. New shares are refused,
   * and those from before are the project's to remove.
   */
  publicly?: boolean;
  list(): Promise<Share[]>;
  /**
   * Adds the principal, or changes its role. Call `check` with the shares as they are now, in the same
   * step as the change. Without it, two owners who remove each other at once leave nobody, and somebody
   * who is removed at that moment can still share.
   */
  put(share: Share, check: Check): Promise<void>;
  remove(principal: Principal, check: Check): Promise<void>;
}

/** What `<agent-share>` reads. */
export interface Sharing {
  name: string;
  roles: readonly Role[];
  organization: { id: string; name: string } | null;
  /** What its organization allows, less what the project does not. */
  rules: Rules;
  warning?: string | undefined;
  shares: (Listed & { role: Role })[];
}
export interface Added {
  share: Listed & { role: Role };
  /** To send to them, when they do not have it yet. */
  url: string | null;
  /** The link was sent to them by email as well. */
  emailed?: boolean | undefined;
}
