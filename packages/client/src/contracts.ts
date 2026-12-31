/**
 * What Agent Access and the projects connected to it say to each other. The server and this client
 * share these types. A new field is optional for whoever reads it, because the two are upgraded
 * apart.
 */

/**
 * Whom something can be shared with. Projects store it beside the item and compare it as text.
 *
 * - `person`: one account, whatever they belong to. For what is their own, not for colleagues.
 * - `member`: one person as part of one organization. It stops matching when they leave it.
 * - `group`, `organization`: whoever is in it at the moment.
 * - `invite`: someone from outside, from the moment they are invited. Matches once they accept.
 * - `everyone`: also people who are not signed in.
 */
export type Principal =
  | `person:${string}`
  | `member:${string}`
  | `group:${string}`
  | `organization:${string}`
  | `invite:${string}`
  | "everyone";

/** Weakest first. A project without comments leaves out `commenter`. */
export const ROLES = ["viewer", "commenter", "editor", "owner"] as const;
export type Role = (typeof ROLES)[number];

/** What an agent may be allowed to do. A project declares the ones it uses. */
export const SCOPES = ["read", "write", "publish"] as const;
export type Scope = (typeof SCOPES)[number];

export type OrganizationRole = "admin" | "member";

/**
 * Set by an organization's admins. The project that holds an item refuses new shares by them. When
 * one is turned off, `invite` principals stop matching by themselves, and a project closes public
 * items by asking for `rules`.
 */
export interface Rules {
  /** Members may invite people from outside to single items. */
  shareOutside: boolean;
  /** Members may open an item to everyone on the internet. */
  sharePublicly: boolean;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  /** False while nobody has shown that the address is theirs. Never decide by such an address. */
  confirmed: boolean;
}

export interface Membership {
  id: string;
  name: string;
  role: OrganizationRole;
  rules: Rules;
}

/** Who somebody is and everything they belong to right now. */
export interface Identity {
  person: Person;
  organizations: Membership[];
  /** Every principal that lets this person in, except `everyone`. */
  principals: Principal[];
  /** Sessions that a project started before this moment are over. */
  signedOutAt: string | null;
}

/** An agent acts for one person in one organization, and `principals` holds nothing beyond that. */
export interface AgentIdentity extends Identity {
  kit?: { personal: boolean };
  agent: { id: string; name: string };
  scopes: Scope[];
  /** Who pays for what it does. Null for someone who is in no organization. */
  organization: string | null;
}

/** A principal as people see it, in a share dialog. */
export interface Listed {
  principal: Principal;
  kind: "person" | "group" | "organization" | "invite" | "everyone";
  name: string;
  /** An email address, or how many people are in a group. */
  detail: string;
  /** Invited, and has not accepted yet. */
  waiting: boolean;
  /** Whose it is. Null for `person` and `everyone`, and for what is gone. */
  organization: string | null;
}

export interface Invited {
  listed: Listed;
  /** To send to them. Null when they already know: a colleague, or someone who accepted earlier. */
  url: string | null;
  /** The link was sent to them by email as well. */
  emailed?: boolean;
}

/** Credits, in steps of 0.001. */
export type Credits = number;

export interface UsageRequest {
  organization: string;
  /**
   * Null for what the project does by itself, with nobody signed in. It counts towards no member's
   * limit, so the project decides how much that may be.
   */
  person: string | null;
  /**
   * The project's own name for this piece of work. The same one again returns the same reservation
   * while it is open, and is refused with `already_paid` once the work was paid.
   */
  reference: string;
  /** What people read in the list of usage: "Claude Opus 5.6", "Image". */
  what: string;
  credits: Credits;
}

export interface Reservation {
  id: string;
  /** What is left for others to reserve. Null when the organization has no limit. */
  available: Credits | null;
}

/** The people whom a principal lets in at this moment. */
export interface Members {
  principal: Principal;
  /** By name. Empty for `everyone`, an invitation nobody accepted, and whatever is gone. */
  people: Person[];
  /** There are more people than an answer holds. */
  more: boolean;
}

/** Another project that this one could work in, on behalf of a person. */
export interface Reachable {
  name: string;
  /** Its MCP address. */
  resource: string;
  scopes: Scope[];
  /** What the person lets this project do there. Null until they were asked and said yes. */
  allowed: { organization: string | null; scopes: Scope[] } | null;
}

/** Opens another project's MCP address for a few minutes, as an agent of the person. */
export interface Pass {
  /** Send it as `Authorization: Bearer`. */
  token: string;
  expiresAt: string;
}

/**
 * What a project is to Agent Kit. `work` belongs to an organization. `personal` holds what is one
 * person's own, so each person chooses it separately and nobody else reads what agents did in it. The
 * one `gateway` is Kit itself, through which agents reach the others.
 */
export const PROJECT_KINDS = ["work", "personal", "gateway"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** A product that one connection to the gateway may use at this moment. */
export interface KitProduct {
  /** What the names of its tools begin with, such as `tables`. */
  handle: string;
  name: string;
  /** Its MCP address. */
  resource: string;
  personal: boolean;
  scopes: Scope[];
  /** Good for this product only, for a minute. */
  pass: Pass;
}

/**
 * How a call of an agent ended. `ok`: done. `refused`: the product said no, and nothing changed.
 * `denied`: it never reached the product, for lack of rights. `failed`: it ended with an error, and
 * nothing changed. `unconfirmed`: nobody heard how it ended.
 */
export const OUTCOMES = ["ok", "refused", "denied", "failed", "unconfirmed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** One call of an agent, without anything that somebody wrote. */
export interface ActionRecord {
  /** Made by whoever reports it. The same one again changes nothing. */
  id: string;
  at: string;
  organization: string;
  person: string;
  /** `agent.id` of the identity that it came with. */
  connection: string;
  /** Joins what the gateway and the product say about the same call. */
  trace: string | null;
  /** The name of the tool, as the product has it. */
  action: string;
  outcome: Outcome;
  /** The id of what it was about. Never its title. */
  item: string | null;
  ms: number | null;
  /** Only the gateway says this: the handle of the product that it called. */
  product?: string | undefined;
}

/** The API for projects. Each is `POST /v1/{name}` with the project's id and secret as Basic auth. */
export interface Api {
  /** Only for the gateway: what this token may use, all of it or the one with this handle. */
  products: { input: { token: string; handle?: string | undefined }; output: KitProduct[] };
  /** What agents did, for the admins of their organization. At most 100 at a time. */
  record: { input: { actions: ActionRecord[] }; output: Record<string, never> };
  identity: { input: { person: string }; output: Identity };
  agent: { input: { token: string }; output: AgentIdentity };
  search: { input: { person: string; organization: string; text: string }; output: Listed[] };
  describe: { input: { principals: Principal[] }; output: Listed[] };
  /** For what needs people and not principals: whom one can mention, or assign something to. */
  members: { input: { principals: Principal[]; offset?: number | undefined }; output: Members[] };
  /** For a public item: its visitor has no identity that would say. */
  rules: { input: { organization: string }; output: Rules };
  invite: {
    input: { person: string; organization: string; email: string; about: string; returnTo: string };
    output: Invited;
  };
  /** Every other project that agents can use. */
  reachable: { input: { person: string }; output: Reachable[] };
  /** Refused with `forbidden` until the person allowed it on the page `/agents/allow`. */
  pass: { input: { person: string; resource: string }; output: Pass };
  /** Holds credits before the work starts. Refused with `no_credits`, `over_limit` or `already_paid`. */
  reserve: { input: UsageRequest & { minutes: number }; output: Reservation };
  /** What it really came to. Zero gives everything back. */
  settle: { input: { id: string; credits: Credits }; output: { available: Credits | null } };
}
export type Operation = keyof Api;

/** What the operator says about a project when they connect it. */
export interface ProjectInput {
  name: string;
  /** Where people open it, such as https://boards.example.com. */
  url: string;
  /** Where it takes people back to after they signed in. */
  callback: string;
  /** Address that agents use. Null when they cannot use it. */
  resource: string | null;
  scopes: Scope[];
  /** Left out: `work` for a new project, and unchanged for one that is connected. */
  kind?: ProjectKind | undefined;
  /** Letters and digits. Left out: made from its name, and unchanged for one that is connected. */
  handle?: string | undefined;
}
export interface ConnectedProject extends ProjectInput {
  id: string;
  /**
   * What agents of each new organization may do with it through Kit. Left out when new organizations
   * do not get it, and by servers before 0.4.
   */
  standard?: Scope[] | undefined;
}
/** Who may use a product through Kit. Several for one person add up. */
export interface Permit {
  project: string;
  /** `organization:…`, `group:…` or `member:…`. */
  principal: Principal;
  scopes: Scope[];
}

/**
 * The API for whoever runs the server: `POST /v1/operator/{name}` with the owner key as Bearer token.
 * The command `agent-access` uses it.
 */
export interface OperatorApi {
  server: {
    input: Record<string, never>;
    output: {
      /** Its address as people know it, which projects are given. */
      url: string;
      /** Null until somebody signed in with the owner key, or `begin` said who they are. */
      operator: { name: string; email: string } | null;
      organizations: { id: string; name: string }[];
      projects: ConnectedProject[];
      /** Left out by servers before 0.3. */
      permits?: Permit[];
    };
  };
  /** Says who runs this server. Changes nothing when somebody does already. */
  begin: { input: { name: string; email: string }; output: { name: string; email: string } };
  organization: { input: { name: string }; output: { id: string } };
  invite: {
    input: { organization: string; email: string; role: OrganizationRole };
    output: { url: string; emailed: boolean };
  };
  /** The secret is not shown again. */
  connect: { input: ProjectInput; output: { id: string; secret: string } };
  /** Its secret stays, and so do agents that are connected, unless its MCP address is another one. */
  update: { input: ProjectInput & { id: string }; output: Record<string, never> };
  /** Makes a new secret. The one before stops working at once. */
  secret: { input: { id: string }; output: { secret: string } };
  disconnect: { input: { id: string }; output: Record<string, never> };
  /** Lets somebody use a product through Kit. Replaces what they had, and no scopes ends it. */
  permit: { input: Permit; output: Record<string, never> };
  /**
   * Permits a product to everybody in each organization, from the moment that one is made. Replaces what
   * new organizations got. No scopes ends that, and takes nothing from those that have it.
   */
  standard: {
    input: {
      project: string;
      scopes: Scope[];
      /** Also to the organizations there are. One in which everybody has a permit already keeps that. */
      existing?: boolean | undefined;
    };
    output: Record<string, never>;
  };
  /**
   * What agents did in an organization, oldest first, half a minute after it was recorded. Send `next`
   * back as `after`, at once or days later. It is always there. No actions means none until now.
   */
  actions: {
    input: { organization: string; after?: string | undefined };
    output: { actions: RecordedAction[]; next: string };
  };
}
export type OperatorOperation = keyof OperatorApi;

/** With the names as they were then. */
export interface RecordedAction extends Omit<ActionRecord, "organization" | "product"> {
  agent: string;
  personName: string | null;
  product: string;
  /**
   * The id of what Kit said about the same call before the product did. Whoever kept that takes this
   * instead.
   */
  replaces?: string;
}

export const ERROR_CODES = {
  invalid: 400,
  unauthorized: 401,
  /** The organization has used up its credits. */
  no_credits: 402,
  /** This person has reached the limit their organization set. */
  over_limit: 402,
  forbidden: 403,
  not_found: 404,
  /** Something changed at the same moment. Trying again can help. */
  conflict: 409,
  /** The work with this reference was done and paid. Trying again does not help. */
  already_paid: 409,
  limit: 413,
  too_many: 429,
  upstream: 502,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

/** What the API answers when something fails. */
export interface Failure {
  error: { code: ErrorCode; message: string };
}

/** An expected failure. `message` says what is wrong and what to do next. */
export class AccessError extends Error {
  override name = "AccessError";
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
  get status() {
    return ERROR_CODES[this.code];
  }
}
