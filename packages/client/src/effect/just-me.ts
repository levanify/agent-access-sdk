/** One person, who holds the owner key. For running a project alone, without Agent Access. */
import { Effect, Redacted } from "effect";
import type { AgentIdentity, Identity, Listed, Principal, Rules } from "../api.ts";
import { roleIn } from "./access.ts";
import { signInFirst } from "./agents.ts";
import {
  bearerOf,
  createBrowser,
  escaped,
  fromOurPage,
  go,
  hmacKey,
  isSigned,
  page,
  random,
  sign,
} from "./browser.ts";
import { refused, WrongSettings } from "./errors.ts";
import { explained, type Operations, PATH, type PeopleShape, type Project } from "./people.ts";
import { unrecorded } from "./recorder.ts";

const MONTH = 30 * 24 * 60 * 60_000;
const SHORTEST = 16;

/**
 * The ids are the same everywhere and never change, so everything stays this person's when the project
 * gets a new owner key.
 */
const PERSON = "me";
const HOME = "home";
const PRINCIPALS: Principal[] = [
  `person:${PERSON}`,
  `member:${HOME}:${PERSON}`,
  `organization:${HOME}`,
];
/** There is nobody to invite. The internet is theirs to open things to. */
const RULES: Rules = { shareOutside: false, sharePublicly: true };

export interface JustMe extends Project {
  /** Whoever has it is the owner. A new one signs out every browser and every agent. */
  readonly ownerKey: Redacted.Redacted;
  /** Part of the cookie's name, so that two projects on one computer do not share it. */
  readonly project: string;
  /** What stands next to what this person writes. */
  readonly name?: string | undefined;
}

export const justMe = Effect.fnUntraced(function* (
  options: JustMe,
): Effect.fn.Return<PeopleShape, WrongSettings> {
  const { path = PATH, resource, scopes } = options;
  const ownerKey = Redacted.value(options.ownerKey);
  if (ownerKey.length < SHORTEST)
    return yield* new WrongSettings({
      message: `The owner key needs at least ${SHORTEST} characters. Make a random one.`,
    });
  const origin = new URL(options.origin).origin;
  const browser = createBrowser({ origin, path, name: options.project, secret: ownerKey });
  const hmac = hmacKey(`agents of ${options.project}:${ownerKey}`);
  /** Made from the owner key and worth less: an agent that has it cannot sign in as the person. */
  const agentKey = hmac.pipe(
    Effect.flatMap((key) => sign(key, "agent")),
    Effect.map((signature) => `me_${signature}`),
  );

  const me: Identity = {
    person: { id: PERSON, name: options.name ?? "Me", email: "", confirmed: true },
    organizations: [{ id: HOME, name: "Just me", role: "admin", rules: RULES }],
    principals: PRINCIPALS,
    signedOutAt: null,
  };
  const agent: AgentIdentity = {
    ...me,
    // As with Agent Access: an agent works for one organization, and not on what is only the person's.
    principals: PRINCIPALS.filter((principal) => !principal.startsWith("person:")),
    agent: { id: "agent", name: "Agent" },
    scopes: [...scopes],
    organization: HOME,
  };

  const listed = (principal: Principal): Listed => {
    const base = { principal, waiting: false, organization: HOME };
    if (principal === `organization:${HOME}`)
      return { ...base, kind: "organization", name: "Just me", detail: "1 person" };
    if (PRINCIPALS.includes(principal))
      return { ...base, kind: "person", name: me.person.name, detail: "" };
    if (principal === "everyone")
      return {
        ...{ principal, kind: "everyone", name: "Everyone", detail: "Anyone on the internet" },
        ...{ waiting: false, organization: null },
      };
    return {
      ...{ principal, kind: "person", name: "Somebody else", detail: "No longer has access" },
      ...{ waiting: false, organization: null },
    };
  };
  const directory: Operations = {
    search: () => Effect.succeed([listed(`member:${HOME}:${PERSON}`)]),
    describe: ({ principals }) => Effect.succeed(principals.map(listed)),
    members: ({ principals }) =>
      Effect.succeed(
        principals.map((principal) => ({
          principal,
          people: PRINCIPALS.includes(principal) ? [me.person] : [],
          more: false,
        })),
      ),
    invite: () =>
      Effect.fail(
        refused("forbidden", "Only you use this. Connect Agent Access to share with other people."),
      ),
  };

  const form = (to: string | null, problem?: string) =>
    page(
      problem ? 403 : 200,
      "Sign in",
      `<form method="post" action="${path}/signin"><input type="hidden" name="return" value="${escaped(to ?? "/")}"><label>Owner key<input type="password" name="key" autocomplete="current-password" required autofocus></label>${problem ? `<p role="alert">${escaped(problem)}</p>` : ""}<button type="submit">Sign in</button></form>`,
    );
  const signIn = Effect.fnUntraced(function* (request: Request) {
    yield* fromOurPage(request, origin);
    const given = new URLSearchParams(yield* Effect.promise(() => request.text()));
    const to = given.get("return");
    if (!(yield* isSame(given.get("key") ?? "", ownerKey)))
      return form(to, "That is not the owner key.");
    return go(browser.ownAddress(to), yield* browser.seal("session", {}, MONTH, request));
  });
  const answer = Effect.fnUntraced(function* (request: Request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${path}/`)) return null;
    switch (`${request.method} ${url.pathname.slice(path.length)}`) {
      case "GET /signin":
        return form(url.searchParams.get("return"));
      case "POST /signin":
        return yield* signIn(request);
      case "POST /signout":
        yield* fromOurPage(request, origin);
        return go("/", browser.forget("session", request));
      default:
        return null;
    }
  });

  return {
    ...unrecorded,
    ...{ kind: "me", scopes, credits: null, passes: null, ask: browser.ask },
    handle: (request) => explained(answer(request)),
    who: Effect.fn("People.who")(function* (request) {
      return (yield* browser.open("session", request)) ? me : null;
    }),
    agent: Effect.fn("People.agent")(function* (request) {
      const given = bearerOf(request);
      if (given && (yield* isSame(given, yield* agentKey))) return agent;
      return yield* signInFirst(given);
    }),
    identity: (person) => Effect.succeed(person === PERSON ? me : null),
    rules: () => Effect.succeed(RULES),
    roleOf: (item, identity) => roleIn(() => Effect.succeed(RULES), item, identity),
    call: (operation, input) => directory[operation](input),
    connecting: () => Effect.map(agentKey, (key) => ({ address: resource, page: null, key })),
  };
});

/** The time it takes says nothing about `wanted`: what is compared is signed with a key nobody knows. */
const isSame = Effect.fnUntraced(function* (given: string, wanted: string) {
  const key = yield* hmacKey(yield* random);
  return yield* isSigned(key, given, yield* sign(key, wanted));
});
