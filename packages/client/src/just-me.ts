/** One person, who holds the owner key. For running a project alone, without Agent Access. */
import { roleOf } from "./access.ts";
import { unrecorded } from "./actions.ts";
import { createBrowser, escaped, go, hmacKey, isSigned, page, sign } from "./browser.ts";
import {
  AccessError,
  type AgentIdentity,
  type Api,
  type Identity,
  type Listed,
  type Principal,
  type Rules,
} from "./contracts.ts";
import { explained, type People, type ProjectOptions } from "./people.ts";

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

export function justMe(
  options: ProjectOptions & {
    /** Whoever has it is the owner. A new one signs out every browser and every agent. */
    ownerKey: string;
    /** Part of the cookie's name, so that two projects on one computer do not share it. */
    project: string;
    /** What stands next to what this person writes. */
    name?: string;
  },
): People {
  const { ownerKey, path = "/access", resource, now = Date.now } = options;
  if (ownerKey.length < SHORTEST)
    throw new Error(`The owner key needs at least ${SHORTEST} characters. Make a random one.`);
  const origin = new URL(options.origin).origin;
  const browser = createBrowser({ origin, path, name: options.project, secret: ownerKey, now });
  const hmac = hmacKey(`agents of ${options.project}:${ownerKey}`);
  /** Made from the owner key and worth less: an agent that has it cannot sign in as the person. */
  const agentKey = async () => `me_${await sign(await hmac, "agent")}`;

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
    scopes: [...options.scopes],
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
  const directory: {
    [Name in "search" | "describe" | "members" | "invite"]: (
      input: Api[Name]["input"],
    ) => Api[Name]["output"];
  } = {
    search: () => [listed(`member:${HOME}:${PERSON}`)],
    describe: ({ principals }) => principals.map(listed),
    members: ({ principals }) =>
      principals.map((principal) => ({
        principal,
        people: PRINCIPALS.includes(principal) ? [me.person] : [],
        more: false,
      })),
    invite: () => {
      throw new AccessError(
        "forbidden",
        "Only you use this. Connect Agent Access to share with other people.",
      );
    },
  };

  const form = (to: string | null, problem?: string) =>
    page(
      problem ? 403 : 200,
      "Sign in",
      `<form method="post" action="${path}/signin"><input type="hidden" name="return" value="${escaped(to ?? "/")}"><label>Owner key<input type="password" name="key" autocomplete="current-password" required autofocus></label>${problem ? `<p role="alert">${escaped(problem)}</p>` : ""}<button type="submit">Sign in</button></form>`,
    );
  async function signIn(request: Request): Promise<Response> {
    fromOurPage(request, origin);
    const form_ = new URLSearchParams(await request.text());
    const to = form_.get("return");
    if (!(await isSame(form_.get("key") ?? "", ownerKey)))
      return form(to, "That is not the owner key.");
    return go(browser.ownAddress(to), await browser.seal("session", {}, MONTH, request));
  }

  return {
    ...unrecorded,
    kind: "me",
    credits: null,
    passes: null,
    handle: (request) =>
      explained(async () => {
        const url = new URL(request.url);
        if (!url.pathname.startsWith(`${path}/`)) return null;
        switch (`${request.method} ${url.pathname.slice(path.length)}`) {
          case "GET /signin":
            return form(url.searchParams.get("return"));
          case "POST /signin":
            return signIn(request);
          case "POST /signout":
            fromOurPage(request, origin);
            return go("/", browser.forget("session", request));
          default:
            return null;
        }
      }),
    who: async (request) => ((await browser.open("session", request)) ? me : null),
    ask: browser.ask,
    async agent(request) {
      const given = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
      if (given && (await isSame(given, await agentKey()))) return agent;
      return Response.json(
        { error: given ? "invalid_token" : "unauthorized" },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );
    },
    identity: async (person) => (person === PERSON ? me : null),
    rules: async () => RULES,
    roleOf: (item, identity) => roleOf(async () => RULES, item, identity),
    call: async (operation, input) => directory[operation](input),
    connecting: async () => ({ address: resource, page: null, key: await agentKey() }),
  };
}

/** SameSite lets a neighbouring subdomain send our cookie, and any page can send a form. */
export function fromOurPage(request: Request, origin: string): void {
  if (request.headers.get("origin") !== origin)
    throw new AccessError("forbidden", `Open the page again at ${origin} and try there.`);
}

/** The time it takes says nothing about `wanted`: what is compared is signed with a key nobody knows. */
async function isSame(given: string, wanted: string): Promise<boolean> {
  const key = await hmacKey(crypto.randomUUID());
  return isSigned(key, given, await sign(key, wanted));
}
