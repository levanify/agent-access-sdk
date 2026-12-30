/** The connection to Agent Access. One per process: it remembers who people are for a minute. */
import {
  AccessError,
  type Api,
  ERROR_CODES,
  type ErrorCode,
  type Identity,
  type Operation,
  type Pass,
  type Principal,
  ROLES,
  type Role,
  type Rules,
} from "./contracts.ts";

export interface AccessSettings {
  /** Address of Agent Access, such as https://access.example.com. */
  url: string;
  /** From the command `agent-access connect`. */
  id: string;
  secret: string;
}

/**
 * Null when nothing is set: the project then runs without Agent Access. Half of the settings is a
 * mistake, and running on would leave the project open.
 */
export function readAccessSettings(env: Record<string, string | undefined>): AccessSettings | null {
  const names = ["AGENT_ACCESS_URL", "AGENT_ACCESS_ID", "AGENT_ACCESS_SECRET"] as const;
  const missing = names.filter((name) => !env[name]);
  if (missing.length === names.length) return null;
  if (missing.length) throw new Error(`Set ${missing.join(" and ")} too, or none of the three.`);
  const [url = "", id = "", secret = ""] = names.map((name) => env[name]);
  return { url, id, secret };
}

export interface Share {
  principal: Principal;
  role: Role;
}

export interface Item {
  organization: string | null;
  shares: readonly Share[];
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

const SECOND = 1000;
const FRESH = 60 * SECOND;
/** How long an answer still counts when Agent Access cannot be reached. */
const USABLE = 10 * 60 * SECOND;
/** Between two tries while it cannot be reached. */
const PAUSE = 5 * SECOND;
const MOST_REMEMBERED = 10_000;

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
interface Options extends Reaching {
  now?: (() => number) | undefined;
}

export function connectAccess(settings: AccessSettings, options: Options = {}): Access {
  const url = settings.url.replace(/\/+$/, "");
  const { now = Date.now, waitUntil } = options;
  const keeping = { now, waitUntil };
  const authorization = `Basic ${btoa(`${settings.id}:${settings.secret}`)}`;

  async function send(path: string, init: RequestInit): Promise<Response> {
    try {
      const late = AbortSignal.timeout(10 * SECOND);
      const signal = init.signal ? AbortSignal.any([late, init.signal]) : late;
      return await (options.fetch ?? fetch)(url + path, { redirect: "manual", ...init, signal });
    } catch (cause) {
      throw unreachable(cause);
    }
  }

  async function ask<Name extends Operation>(
    operation: Name,
    input: Api[Name]["input"],
    { signal = null }: { signal?: AbortSignal | null } = {},
  ): Promise<Api[Name]["output"]> {
    const response = await send(`/v1/${operation}`, {
      signal,
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const body: unknown = await response.json().catch((cause) => {
      throw unreachable(cause);
    });
    if (response.ok) return body as Api[Name]["output"];
    const { code, message } = (body as { error?: { code?: string; message?: string } }).error ?? {};
    // Newer servers may say something that this client does not know.
    if (response.status >= 500 || !code || !Object.hasOwn(ERROR_CODES, code))
      throw unreachable(new Error(`Agent Access answered ${response.status}`));
    throw new AccessError(code as ErrorCode, message ?? "");
  }

  const identities = remember(keeping, async (person) => {
    try {
      return await ask("identity", { person });
    } catch (error) {
      if (error instanceof AccessError && error.code === "not_found") return null;
      throw error;
    }
  });
  const passes = remember(keeping, (key) => {
    const [person = "", resource = ""] = JSON.parse(key) as string[];
    return ask("pass", { person, resource });
  });
  const rules = remember(keeping, (organization) => ask("rules", { organization }));

  return {
    settings: { ...settings, url },
    identity: (person, { fresh = false } = {}) => identities(person, fresh),
    rules: (organization) => rules(organization, false),
    roleOf: (item, identity) => roleOf((id) => rules(id, false), item, identity),
    // Nothing remembers a refusal, so it works as soon as the person comes back from allowing it.
    pass: (person, resource) =>
      passes(JSON.stringify([person, resource]), false).catch((error) => {
        if (error instanceof AccessError && error.code === "forbidden") return null;
        throw error;
      }),
    call: ask,
    fetch: send,
  };
}

export async function roleOf(
  rules: Directory["rules"],
  { organization, shares }: Item,
  identity: Identity | null,
): Promise<Role | null> {
  const role = roleFrom(shares, identity, { sharePublicly: false });
  const open = roleFrom(shares, identity, { sharePublicly: true });
  if (role === open || !organization) return open;
  // The admins of its organization may have closed public items since this one was shared.
  return (await rules(organization)).sharePublicly ? open : role;
}

/**
 * `roleOf` for inside a transaction, where nothing can be waited for. Ask for the identity and the
 * rules of the item's organization before it, and read the shares in it.
 */
export function roleFrom(
  shares: readonly Share[],
  identity: Identity | null,
  { sharePublicly }: Pick<Rules, "sharePublicly">,
): Role | null {
  const mine = new Set<Principal>(identity?.principals);
  if (sharePublicly) mine.add("everyone");
  return strongest(shares.filter(({ principal }) => mine.has(principal)));
}

const rank = (role: Role) => ROLES.indexOf(role);
const strongest = (shares: readonly Share[]): Role | null =>
  shares.reduce<Role | null>(
    (best, { role }) => (best && rank(best) >= rank(role) ? best : role),
    null,
  );

const unreachable = (cause: unknown) =>
  Object.assign(new AccessError("upstream", "Agent Access cannot be reached. Try again soon."), {
    cause,
  });

/** Keeps answers for a minute, and asks once for everybody who wants the same one meanwhile. */
function remember<Value>(
  { now, waitUntil }: { now: () => number; waitUntil: Reaching["waitUntil"] },
  load: (key: string) => Promise<Value>,
) {
  interface Known {
    value: Value;
    at: number;
    askAgain: number;
    /** Which question it answers. An answer can be overtaken by that to a later one. */
    question: number;
  }
  let questions = 0;
  const known = new Map<string, Known>();
  const running = new Map<string, Promise<Value>>();

  async function ask(key: string): Promise<Value> {
    const at = now();
    const question = ++questions;
    try {
      const value = await load(key);
      const later = known.get(key);
      if (later && later.question > question) return later.value;
      known.delete(key);
      known.set(key, { value, at, askAgain: at + FRESH, question });
      // The oldest answer stands first.
      for (const oldest of known.keys()) {
        if (known.size <= MOST_REMEMBERED) break;
        known.delete(oldest);
      }
      return value;
    } catch (error) {
      const last = known.get(key);
      const cannotReach = error instanceof AccessError && error.code === "upstream";
      if (!cannotReach || !last || now() - last.at > USABLE) throw error;
      last.askAgain = now() + PAUSE;
      return last.value;
    }
  }

  return (key: string, fresh: boolean): Promise<Value> => {
    const last = known.get(key);
    if (last && !fresh && now() < last.askAgain) return Promise.resolve(last.value);
    const already = running.get(key);
    // What started before could still answer with how it was before.
    if (already && !fresh) return already;
    const promise = ask(key).finally(() => {
      if (running.get(key) === promise) running.delete(key);
    });
    running.set(key, promise);
    waitUntil?.(promise.catch(() => {}));
    return promise;
  };
}
