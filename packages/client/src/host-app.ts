/**
 * The app that a project is part of, which has people of its own. Its server signs a short message
 * that says who somebody is (a JSON Web Token, HS256), and this trusts it.
 */

import { type Directory, roleOf } from "./access.ts";
import { unrecorded } from "./actions.ts";
import {
  base64url,
  bytes,
  createBrowser,
  fromJson,
  go,
  hmacKey,
  isSigned,
  sign,
} from "./browser.ts";
import {
  AccessError,
  type AgentIdentity,
  type Identity,
  type Listed,
  type OrganizationRole,
  type Person,
  type Principal,
  type Rules,
  SCOPES,
  type Scope,
} from "./contracts.ts";
import { fromOurPage } from "./just-me.ts";
import { explained, type People, type ProjectOptions } from "./people.ts";

const SECOND = 1000;
const HOUR = 3600 * SECOND;
/** A message can be copied on its way, so it is not good for long. */
const LONGEST = HOUR;
const SHORTEST_SECRET = 32;
/**
 * Node takes 16 KB for the address and all headers of a request. With a longer session it would refuse
 * everything, also signing out, until the cookies end.
 */
const LONGEST_SESSION = 15_000;
/** Never a colon, which separates the parts of a principal. */
const isId = (id: unknown): id is string => typeof id === "string" && /^[\w.@|-]{1,200}$/.test(id);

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

/** Signs what a host app says. For its server only, because whoever has the secret can be anybody. */
export async function signHostPerson(
  secret: string,
  /** Address of the project that the message is for. */
  origin: string,
  person: HostPerson,
  { seconds = 300, now = Date.now } = {},
): Promise<string> {
  const iat = Math.floor(now() / SECOND);
  const { id: sub, ...rest } = person;
  const claims = { ...rest, sub, aud: new URL(origin).origin, iat, exp: iat + seconds };
  const text = [{ alg: "HS256", typ: "JWT" }, claims]
    .map((part) => base64url(bytes(JSON.stringify(part))))
    .join(".");
  return `${text}.${await sign(await hmacKey(secret), text)}`;
}

export function hostApp(
  options: ProjectOptions & {
    /** Shared with the app's server. */
    secret: string;
    /** Part of the cookie's name, so that two projects on one computer do not share it. */
    project: string;
    /** The app's page that sends people to `{path}/enter?token=…&return=…`, or posts the two there. */
    signInUrl: string;
    /** Whether an item can be opened to people who are not signed in. */
    sharePublicly?: boolean;
    /** Lets people share with others whom the app knows. Without it they are not found. */
    directory?: Pick<Directory, "call"> & Pick<People, "identity">;
  },
): People {
  const { secret, path = "/access", directory, now = Date.now, resource } = options;
  if (secret.length < SHORTEST_SECRET)
    throw new Error(`The host app's secret needs at least ${SHORTEST_SECRET} characters.`);
  const origin = new URL(options.origin).origin;
  const browser = createBrowser({ origin, path, name: options.project, secret, now });
  const key = hmacKey(secret);
  const rules: Rules = { shareOutside: false, sharePublicly: options.sharePublicly ?? false };

  /** Null for anything that the app did not sign, or not for this project, or too long ago. */
  async function read(token: string): Promise<{ said: HostPerson; until: number } | null> {
    const [head = "", body = "", signature = "", ...more] = token.split(".");
    if (more.length || fromJson(head)?.alg !== "HS256") return null;
    if (!(await isSigned(await key, `${head}.${body}`, signature))) return null;
    const claims = fromJson(body);
    const [iat, exp] = [Number(claims?.iat) * SECOND, Number(claims?.exp) * SECOND];
    const inTime = iat <= now() + 30 * SECOND && exp > now() && exp - iat <= LONGEST;
    if (!claims || claims.aud !== origin || !inTime) return null;
    const { sub, name, email, organizations = [], agent } = claims;
    const said = { id: sub, name, email, organizations, agent } as HostPerson;
    if (!isHostPerson(said))
      throw new AccessError(
        "invalid",
        "The app signed something incomplete: sub and name are texts, and organizations and agent are as documented.",
      );
    return { said, until: exp };
  }

  const identityOf = (said: HostPerson): Identity => {
    const only = said.agent && { organization: said.agent.organization };
    const organizations = (said.organizations ?? []).filter(
      ({ id }) => !only || id === only.organization,
    );
    const own: Principal[] = only?.organization ? [] : [`person:${said.id}`];
    return {
      person: { id: said.id, name: said.name, email: said.email ?? "", confirmed: true },
      organizations: organizations.map(({ id, name, role = "member" }) => ({
        ...{ id, name, role, rules },
      })),
      principals: [
        ...own,
        ...organizations.flatMap(({ id, groups = [] }): Principal[] => [
          `member:${id}:${said.id}`,
          `organization:${id}`,
          ...groups.map((group): Principal => `group:${group}`),
        ]),
      ],
      signedOutAt: null,
    };
  };
  const bearer = async (request: Request) => {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    return token ? read(token) : null;
  };

  async function enter(request: Request, given: URLSearchParams): Promise<Response> {
    const found = await read(given.get("token") ?? "");
    if (!found || found.said.agent)
      throw new AccessError(
        "forbidden",
        "This link is used up. Go back to the app and open it again.",
      );
    // As long as the message itself: the app decides how long somebody stays.
    const lifetime = found.until - now();
    const session = await browser.seal("session", { said: found.said }, lifetime, request);
    const length = session.reduce((sum, each) => sum + each.indexOf(";") + 2, 0);
    if (length > LONGEST_SESSION)
      throw new AccessError(
        "limit",
        "You are in too many groups to sign in here. Ask whoever runs the app that sent you to name only the groups that this is shared with.",
      );
    return go(browser.ownAddress(given.get("return")), session);
  }

  return {
    ...unrecorded,
    kind: "host",
    credits: null,
    passes: null,
    handle: (request) =>
      explained(async () => {
        const url = new URL(request.url);
        if (!url.pathname.startsWith(`${path}/`)) return null;
        switch (`${request.method} ${url.pathname.slice(path.length)}`) {
          case "GET /signin": {
            const to = new URL(options.signInUrl);
            to.searchParams.set("return", browser.ownAddress(url.searchParams.get("return")));
            return go(to.href);
          }
          case "GET /enter":
            return enter(request, url.searchParams);
          case "POST /enter":
            return enter(request, new URLSearchParams(await request.text()));
          case "POST /signout":
            fromOurPage(request, origin);
            return go("/", browser.forget("session", request));
          default:
            return null;
        }
      }),
    async who(request) {
      if (request.headers.has("authorization")) {
        const found = await bearer(request);
        return found && !found.said.agent ? identityOf(found.said) : null;
      }
      const session = await browser.open<{ said: HostPerson }>("session", request);
      return session && identityOf(session.said);
    },
    ask: browser.ask,
    async agent(request) {
      const found = await bearer(request);
      const agent = found?.said.agent;
      const identity = found && identityOf(found.said);
      const lost = agent?.organization && !identity?.organizations.length;
      if (!agent || !identity || lost)
        return Response.json(
          { error: "unauthorized" },
          { status: 401, headers: { "www-authenticate": "Bearer" } },
        );
      return {
        ...identity,
        agent: { id: agent.id, name: agent.name },
        scopes: options.scopes.filter((scope) => agent.scopes.includes(scope)),
        organization: agent.organization,
      } satisfies AgentIdentity;
    },
    identity: async (person) => (await directory?.identity(person)) ?? null,
    rules: async () => rules,
    roleOf: (item, identity) => roleOf(async () => rules, item, identity),
    call: async (operation, input) => {
      if (operation === "invite")
        throw new AccessError("forbidden", "People are added in the app that this belongs to.");
      if (directory) return directory.call(operation, input);
      return withoutDirectory(operation, input) as never;
    },
    connecting: async () => ({ address: resource, page: options.signInUrl, key: null }),
  };
}

/** What can be said about people from their principals alone. */
function withoutDirectory(operation: "search" | "describe" | "members", input: object) {
  if (operation === "search") return [];
  const { principals } = input as { principals: Principal[] };
  if (operation === "members")
    return principals.map((principal) => ({ principal, people: [] as Person[], more: false }));
  return principals.map((principal): Listed => {
    const [kind = "", first = "", second = ""] = principal.split(":");
    if (principal === "everyone")
      return {
        ...{ principal, kind: "everyone", name: "Everyone", detail: "Anyone on the internet" },
        ...{ waiting: false, organization: null },
      };
    return {
      principal,
      kind: kind === "group" || kind === "organization" ? kind : "person",
      name: second || first,
      ...{ detail: "", waiting: false, organization: kind === "person" ? null : first },
    };
  });
}

function isHostPerson({ id, name, email, organizations, agent }: HostPerson): boolean {
  const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const fits =
    isId(id) &&
    text(name) &&
    (email === undefined || typeof email === "string") &&
    Array.isArray(organizations) &&
    organizations.every(
      (each) =>
        isId(each?.id) &&
        text(each.name) &&
        (each.role === undefined || each.role === "admin" || each.role === "member") &&
        (each.groups === undefined || (Array.isArray(each.groups) && each.groups.every(isId))),
    );
  if (!fits || !agent) return fits;
  return (
    isId(agent.id) &&
    text(agent.name) &&
    (agent.organization === null || isId(agent.organization)) &&
    Array.isArray(agent.scopes) &&
    agent.scopes.every((scope) => SCOPES.includes(scope))
  );
}
