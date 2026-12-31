/**
 * The app that a project is part of, which has people of its own. Its server signs a short message
 * that says who somebody is (a JSON Web Token, HS256), and this trusts it.
 */
import { Clock, Effect, Option, Redacted, Schema } from "effect";
import type { Identity, Listed, Principal, Rules, Scope } from "../api.ts";
import type { HostPerson } from "../types.ts";
import { roleIn } from "./access.ts";
import { signInFirst } from "./agents.ts";
import {
  base64url,
  bearerOf,
  bytes,
  createBrowser,
  fromJson,
  fromOurPage,
  go,
  hmacKey,
  isSigned,
  sign,
} from "./browser.ts";
import { refused, WrongSettings } from "./errors.ts";
import {
  type Directory,
  explained,
  type Operations,
  PATH,
  type PeopleShape,
  type Project,
} from "./people.ts";
import { unrecorded } from "./recorder.ts";
import { Scope as ScopeWord } from "./schemas.ts";

const SECOND = 1000;
/** A message can be copied on its way, so it is not good for long. */
const LONGEST = 3600 * SECOND;
const SHORTEST_SECRET = 32;
/**
 * Node takes 16 KB for the address and all headers of a request. With a longer session it would refuse
 * everything, also signing out, until the cookies end.
 */
const LONGEST_SESSION = 15_000;

/** Never a colon, which separates the parts of a principal. */
const Id = Schema.String.check(Schema.isPattern(/^[\w.@|-]{1,200}$/));
const Name = Schema.String.check(Schema.isPattern(/\S/));
const Agent = Schema.Struct({
  id: Id,
  name: Name,
  scopes: Schema.Array(ScopeWord),
  organization: Schema.NullOr(Id),
});
const Said = Schema.Struct({
  id: Id,
  name: Name,
  email: Schema.optional(Schema.String),
  organizations: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Id,
        name: Name,
        role: Schema.optional(Schema.Literals(["admin", "member"])),
        groups: Schema.optional(Schema.Array(Id)),
      }),
    ),
  ),
  agent: Schema.optional(Schema.NullOr(Agent)),
});
type Said = typeof Said.Type;
const saidIn = Schema.decodeUnknownOption(Said);
const sessionIn = Schema.decodeUnknownOption(Schema.Struct({ said: Said }));

/** Signs what a host app says. For its server only, because whoever has the secret can be anybody. */
export const signHostPerson = Effect.fnUntraced(function* (
  secret: Redacted.Redacted,
  /** Address of the project that the message is for. */
  origin: string,
  person: HostPerson,
  seconds = 300,
) {
  const iat = Math.floor((yield* Clock.currentTimeMillis) / SECOND);
  const { id: sub, ...rest } = person;
  const claims = { ...rest, sub, aud: new URL(origin).origin, iat, exp: iat + seconds };
  const text = [{ alg: "HS256", typ: "JWT" }, claims]
    .map((part) => base64url(bytes(JSON.stringify(part))))
    .join(".");
  return `${text}.${yield* sign(yield* hmacKey(Redacted.value(secret)), text)}`;
});

export interface HostApp extends Project {
  /** Shared with the app's server. */
  readonly secret: Redacted.Redacted;
  /** Part of the cookie's name, so that two projects on one computer do not share it. */
  readonly project: string;
  /** The app's page that sends people to `{path}/enter?token=…&return=…`, or posts the two there. */
  readonly signInUrl: string;
  /** Whether an item can be opened to people who are not signed in. */
  readonly sharePublicly?: boolean | undefined;
  /** Lets people share with others whom the app knows. Without it they are not found. */
  readonly directory?: (Pick<Directory, "call"> & Pick<PeopleShape, "identity">) | undefined;
}

export const hostApp = Effect.fnUntraced(function* (
  options: HostApp,
): Effect.fn.Return<PeopleShape, WrongSettings> {
  const { path = PATH, directory, resource, scopes } = options;
  const secret = Redacted.value(options.secret);
  if (secret.length < SHORTEST_SECRET)
    return yield* new WrongSettings({
      message: `The host app's secret needs at least ${SHORTEST_SECRET} characters.`,
    });
  const origin = new URL(options.origin).origin;
  const browser = createBrowser({ origin, path, name: options.project, secret });
  const key = hmacKey(secret);
  const rules: Rules = { shareOutside: false, sharePublicly: options.sharePublicly ?? false };

  /** Null for anything that the app did not sign, or not for this project, or too long ago. */
  const read = Effect.fnUntraced(function* (token: string) {
    const [head = "", body = "", signature = "", ...more] = token.split(".");
    if (more.length || fromJson(head)?.alg !== "HS256") return null;
    if (!(yield* isSigned(yield* key, `${head}.${body}`, signature))) return null;
    const claims = fromJson(body);
    const now = yield* Clock.currentTimeMillis;
    const [iat, exp] = [Number(claims?.iat) * SECOND, Number(claims?.exp) * SECOND];
    const inTime = iat <= now + 30 * SECOND && exp > now && exp - iat <= LONGEST;
    if (!claims || claims.aud !== origin || !inTime) return null;
    const { sub, name, email, organizations, agent } = claims;
    const said = saidIn({ id: sub, name, email, organizations, agent });
    if (Option.isNone(said))
      return yield* refused(
        "invalid",
        "The app signed something incomplete: sub and name are texts, and organizations and agent are as documented.",
      );
    return { said: said.value, left: exp - now };
  });
  const bearer = (request: Request) => {
    const token = bearerOf(request);
    return token ? read(token) : Effect.succeed(null);
  };

  const identityOf = (said: Said): Identity => {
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

  const enter = Effect.fnUntraced(function* (request: Request, given: URLSearchParams) {
    const found = yield* read(given.get("token") ?? "");
    if (!found || found.said.agent)
      return yield* refused(
        "forbidden",
        "This link is used up. Go back to the app and open it again.",
      );
    // As long as the message itself: the app decides how long somebody stays.
    const session = yield* browser.seal("session", { said: found.said }, found.left, request);
    const length = session.reduce((sum, each) => sum + each.indexOf(";") + 2, 0);
    if (length > LONGEST_SESSION)
      return yield* refused(
        "limit",
        "You are in too many groups to sign in here. Ask whoever runs the app that sent you to name only the groups that this is shared with.",
      );
    return go(browser.ownAddress(given.get("return")), session);
  });
  const answer = Effect.fnUntraced(function* (request: Request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${path}/`)) return null;
    switch (`${request.method} ${url.pathname.slice(path.length)}`) {
      case "GET /signin": {
        const to = new URL(options.signInUrl);
        to.searchParams.set("return", browser.ownAddress(url.searchParams.get("return")));
        return go(to.href);
      }
      case "GET /enter":
        return yield* enter(request, url.searchParams);
      case "POST /enter": {
        const sent = yield* Effect.promise(() => request.text());
        return yield* enter(request, new URLSearchParams(sent));
      }
      case "POST /signout":
        yield* fromOurPage(request, origin);
        return go("/", browser.forget("session", request));
      default:
        return null;
    }
  });

  return {
    ...unrecorded,
    ...{ kind: "host", scopes, credits: null, passes: null, ask: browser.ask },
    handle: (request) => explained(answer(request)),
    who: Effect.fn("People.who")(function* (request) {
      if (request.headers.has("authorization")) {
        const found = yield* bearer(request);
        return found && !found.said.agent ? identityOf(found.said) : null;
      }
      const session = Option.getOrNull(sessionIn(yield* browser.open("session", request)));
      return session && identityOf(session.said);
    }),
    agent: Effect.fn("People.agent")(function* (request) {
      const found = yield* bearer(request);
      const agent = found?.said.agent;
      const identity = found && identityOf(found.said);
      const lost = agent?.organization && !identity?.organizations.length;
      if (!agent || !identity || lost) return yield* signInFirst(undefined);
      return {
        ...identity,
        agent: { id: agent.id, name: agent.name },
        scopes: scopes.filter((scope: Scope) => agent.scopes.includes(scope)),
        organization: agent.organization,
      };
    }),
    identity: (person) => directory?.identity(person) ?? Effect.succeed(null),
    rules: () => Effect.succeed(rules),
    roleOf: (item, identity) => roleIn(() => Effect.succeed(rules), item, identity),
    call: (operation, input) =>
      directory && operation !== "invite"
        ? directory.call(operation, input)
        : withoutDirectory[operation](input),
    connecting: () => Effect.succeed({ address: resource, page: options.signInUrl, key: null }),
  };
});

/** Nobody is invited here, also when the app has a directory. */
const uninvited = () =>
  Effect.fail(refused("forbidden", "People are added in the app that this belongs to."));
/** What can be said about people from their principals alone. */
const withoutDirectory: Operations = {
  search: () => Effect.succeed([]),
  describe: ({ principals }) => Effect.succeed(principals.map(listed)),
  members: ({ principals }) =>
    Effect.succeed(principals.map((principal) => ({ principal, people: [], more: false }))),
  invite: uninvited,
};
const listed = (principal: Principal): Listed => {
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
};
