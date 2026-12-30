/** What a project may rely on, whichever kind of `People` it runs with. */
import { describe, expect, test } from "vitest";
import {
  connectAgent,
  idOf,
  join,
  location,
  organization,
  World,
} from "../../core/test/support.ts";
import {
  type AgentIdentity,
  agentAccess,
  answerSharing,
  type HostPerson,
  hostApp,
  type Identity,
  justMe,
  type People,
  type ProjectOptions,
  readPeople,
  type Share,
  signHostPerson,
} from "../src/index.ts";
import { pretendPeople } from "../src/testing.ts";

const ORIGIN = "https://boards.example.com";
const SECRET = "a secret of at least thirty-two characters";
const options: ProjectOptions = {
  ...{ origin: ORIGIN, resource: `${ORIGIN}/mcp`, scopes: ["read", "write"] },
};

/** One person of one organization, with one agent that works for it. */
interface Start {
  people: People;
  /** Signs in as a browser does, and gives the cookies. */
  signIn(): Promise<string>;
  /** The `Authorization` of the agent. */
  agent: string;
  /** Takes away everything that this person had. */
  end(): Promise<void>;
}

const cookieFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((each) => each.split(";")[0] ?? "")
    .filter((each) => !each.endsWith("="))
    .join("; ");
const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(ORIGIN + path, { headers });
const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(ORIGIN + path, { method: "POST", headers, body: new URLSearchParams(body) });

const kinds: Record<string, () => Promise<Start>> = {
  async "Agent Access"() {
    const world = await World.start();
    const olive = await world.operator();
    const acme = await organization(olive);
    const boards = await world.project();
    const mia = await join(olive, acme, { name: "Mia", email: "mia@example.com" });
    const { access_token: token } = await connectAgent(mia, boards, acme);
    const people = agentAccess({
      ...{ ...options, origin: boards.origin, resource: boards.resource },
      now: () => world.ports.clock.getTime(),
      settings: { url: world.config.appOrigin, id: boards.id, secret: boards.secret },
      fetch: (input, init) => {
        const { pathname, search } = new URL(String(input));
        return world.fetch(pathname + search, init);
      },
    });
    const id = await idOf(mia, boards);
    return {
      people,
      agent: `Bearer ${token}`,
      async signIn() {
        const began = people.ask(get("/b/1?x=2"));
        const start = await people.handle(get(location(began)));
        const asked = new URL(location(start as Response));
        const back = new URL(location(await mia.send(asked.pathname + asked.search)));
        const done = await people.handle(
          get(back.pathname + back.search, { cookie: cookieFrom(start as Response) }),
        );
        expect(location(done as Response)).toBe(`${ORIGIN}/b/1?x=2`);
        return cookieFrom(done as Response);
      },
      async end() {
        await olive.submit(`/organizations/${acme}/people`, "remove", { person: id });
        world.ports.clock = new Date(world.ports.clock.getTime() + 60_000);
      },
    };
  },

  async "Just me"() {
    const settings = { ...options, project: "boards", name: "Mia" };
    let people = justMe({ ...settings, ownerKey: SECRET });
    const { key } = await people.connecting((await people.identity("me")) as Identity);
    // A new owner key takes the place of the old one.
    const now: People = new Proxy({} as People, {
      get: (_, name) => people[name as keyof People],
    });
    return {
      people: now,
      agent: `Bearer ${key}`,
      async signIn() {
        const at = location(people.ask(get("/b/1?x=2")));
        const form = await people.handle(get(at));
        const to = /name="return" value="([^"]*)"/.exec((await form?.text()) ?? "")?.[1] ?? "";
        const sent = { key: SECRET, return: to.replaceAll("&#38;", "&") };
        const done = await people.handle(post("/access/signin", sent, { origin: ORIGIN }));
        expect(location(done as Response)).toBe(`${ORIGIN}/b/1?x=2`);
        return cookieFrom(done as Response);
      },
      async end() {
        people = justMe({ ...settings, ownerKey: `${SECRET}, but a new one` });
      },
    };
  },

  async "A host app"() {
    let clock = Date.now();
    const now = () => clock;
    const signInUrl = "https://app.example.com/open-boards";
    const people = hostApp({ ...options, project: "boards", secret: SECRET, signInUrl, now });
    const mia: HostPerson = {
      ...{ id: "mia-1", name: "Mia", email: "mia@example.com" },
      organizations: [
        { id: "acme", name: "Acme", groups: ["design"] },
        { id: "other", name: "Other", groups: ["elsewhere"] },
      ],
    };
    const agent = {
      ...{ id: "claude", name: "Claude", organization: "acme" },
      scopes: ["read", "write"] as const,
    };
    return {
      people,
      agent: `Bearer ${await signHostPerson(SECRET, ORIGIN, { ...mia, agent }, { now })}`,
      async signIn() {
        const to = await people.handle(get(location(people.ask(get("/b/1?x=2")))));
        const app = new URL(location(to as Response));
        expect(app.origin + app.pathname).toBe(signInUrl);
        const back = new URL(app.searchParams.get("return") ?? "");
        const enter = new URLSearchParams({
          token: await signHostPerson(SECRET, ORIGIN, mia, { now }),
          return: back.pathname + back.search,
        });
        const done = await people.handle(get(`/access/enter?${enter}`));
        expect(location(done as Response)).toBe(`${ORIGIN}/b/1?x=2`);
        return cookieFrom(done as Response);
      },
      // The app signs nothing more, and what it signed runs out.
      async end() {
        clock += 5 * 60_000;
      },
    };
  },

  async "The stand-in for tests"() {
    const people = pretendPeople(options);
    const acme = people.organization("Acme");
    const mia = people.person("Mia", acme, people.organization("Other"));
    return {
      people,
      agent: `Bearer ${people.allow(mia.id, { organization: acme })}`,
      signIn: async () => mia.cookie,
      async end() {
        people.leave(mia.id, acme);
      },
    };
  },
};

describe.each(Object.entries(kinds))("%s", (kind, start) => {
  test("a stranger is nobody, and is sent to sign in", async () => {
    const { people } = await start();
    expect(await people.who(get("/"))).toBeNull();
    expect(location(people.ask(get("/b/1")))).toBe("/access/signin?return=%2Fb%2F1");
    expect(await people.handle(get("/b/1"))).toBeNull();
    const refused = await people.agent(get("/mcp"));
    expect(refused).toBeInstanceOf(Response);
    expect((refused as Response).status).toBe(401);
    expect((refused as Response).headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  test("somebody who signed in has a name, an organization, and what lets them in", async () => {
    const { people, signIn } = await start();
    const who = (await people.who(get("/", { cookie: await signIn() }))) as Identity;
    expect(who.person.name).toBe("Mia");
    const { id } = who.organizations[0] as Identity["organizations"][number];
    expect(who.principals).toEqual(
      expect.arrayContaining([
        ...[`person:${who.person.id}`, `member:${id}:${who.person.id}`, `organization:${id}`],
      ]),
    );
    const mine = {
      organization: id,
      shares: [{ principal: `organization:${id}`, role: "editor" }],
    };
    expect(await people.roleOf(mine as { organization: string; shares: Share[] }, who)).toBe(
      "editor",
    );
    expect(await people.roleOf({ organization: id, shares: [] }, who)).toBeNull();
  });

  test("a cookie that somebody made up or changed is worth nothing", async () => {
    const { people, signIn } = await start();
    const cookie = await signIn();
    const [name = "", value = ""] = cookie.split(/=(.*)/s);
    for (const wrong of ["", "x", "x.y", `${value}x`, `x${value}`, `${value.split(".")[0]}.`])
      expect(await people.who(get("/", { cookie: `${name}=${wrong}` }))).toBeNull();
  });

  test("an agent never gets more than its person, and only for one organization", async () => {
    const { people, signIn, agent } = await start();
    const who = (await people.who(get("/", { cookie: await signIn() }))) as Identity;
    const it = (await people.agent(get("/mcp", { authorization: agent }))) as AgentIdentity;
    expect(it.person.id).toBe(who.person.id);
    expect(it.agent.name).toMatch(/\w/);
    expect(it.organizations.map(({ id }) => id)).toEqual([it.organization]);
    expect(it.principals.length).toBeGreaterThan(0);
    for (const principal of it.principals) expect(who.principals).toContain(principal);
    expect(it.principals).not.toContain(`person:${who.person.id}`);
    expect(it.scopes).toEqual(["read", "write"]);
  });

  test("an agent's key does not open the pages, and a person's cookie is no agent", async () => {
    const { people, signIn, agent } = await start();
    const token = agent.replace("Bearer ", "");
    expect(await people.who(get("/", { authorization: agent }))).toBeNull();
    const cookie = await signIn();
    expect(await people.agent(get("/mcp", { cookie }))).toBeInstanceOf(Response);
    const [name] = cookie.split("=");
    expect(await people.who(get("/", { cookie: `${name}=${token}` }))).toBeNull();
    const changed = get("/mcp", { authorization: `${agent}x` });
    expect(await people.agent(changed)).toBeInstanceOf(Response);
  });

  test("an agent cannot change who has access, and its person can", async () => {
    const { people, signIn, agent } = await start();
    const who = (await people.who(get("/", { cookie: await signIn() }))) as Identity;
    const it = (await people.agent(get("/mcp", { authorization: agent }))) as AgentIdentity;
    const organization = who.organizations[0]?.id ?? "";
    const mine: Share = { principal: `member:${organization}:${who.person.id}`, role: "owner" };
    const shares = [mine];
    const item = {
      ...{ name: "Plan", url: `${ORIGIN}/b/1`, organization, roles: ["viewer", "owner"] as const },
      list: async () => shares,
      put: async (share: Share) => void shares.push(share),
      remove: async () => {},
    };
    const share = () =>
      new Request(`${ORIGIN}/b/1/sharing`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ principal: `organization:${organization}`, role: "viewer" }),
      });
    expect((await answerSharing(people, share(), it, item)).status).toBe(403);
    expect(shares).toHaveLength(1);
    expect((await answerSharing(people, share(), who, item)).status).toBe(200);
    expect(shares).toHaveLength(2);
  });

  test("says who is behind a principal, or nobody", async () => {
    const { people, signIn } = await start();
    const who = (await people.who(get("/", { cookie: await signIn() }))) as Identity;
    const principals = [who.principals[1] as `member:${string}`, "everyone", "group:grp_gone"];
    const found = await people.call("members", { principals: principals as Share["principal"][] });
    expect(found.map(({ principal }) => principal)).toEqual(principals);
    expect(found.slice(1).map((each) => each.people)).toEqual([[], []]);
    // A host app need not have a directory. Then nobody is made up.
    const expected = kind === "A host app" ? [] : [who.person.id];
    expect(found[0]?.people.map(({ id }) => id)).toEqual(expected);
  });

  test("what somebody lost is closed to them, and to their agent", async () => {
    const { people, signIn, agent, end } = await start();
    const cookie = await signIn();
    const before = (await people.who(get("/", { cookie }))) as Identity;
    const organization = before.organizations[0]?.id ?? "";
    const share: Share = { principal: `organization:${organization}`, role: "editor" };
    await end();
    const now = await people.who(get("/", { cookie }));
    expect(await people.roleOf({ organization, shares: [share] }, now)).toBeNull();
    expect(await people.agent(get("/mcp", { authorization: agent }))).toBeInstanceOf(Response);
  });

  test("only our own page signs somebody out", async () => {
    const { people, signIn } = await start();
    const cookie = await signIn();
    const signOut = (headers: Record<string, string>) =>
      people.handle(post("/access/signout", {}, { cookie, ...headers }));
    expect((await signOut({}))?.status).toBe(403);
    expect((await signOut({ origin: "https://evil.example" }))?.status).toBe(403);
    const done = (await signOut({ origin: ORIGIN })) as Response;
    expect(done.status).toBe(303);
    expect(done.headers.getSetCookie().join()).toContain("Max-Age=0");
  });
});

describe("just me", () => {
  const people = justMe({ ...options, project: "boards", ownerKey: SECRET });
  const enter = (key: string, to: string, origin = ORIGIN) =>
    people.handle(post("/access/signin", { key, return: to }, { origin }));

  test("lets in nobody without the owner key, and leads nowhere else", async () => {
    const refused = await enter("wrong", '"><script>');
    expect(refused?.status).toBe(403);
    expect(refused?.headers.getSetCookie()).toEqual([]);
    expect(await refused?.text()).not.toContain("<script>");
    expect((await enter(SECRET, "/", "https://evil.example"))?.status).toBe(403);
    for (const to of ["//evil.example", "https://evil.example", "/access/signin"])
      expect(location((await enter(SECRET, to)) as Response)).toBe(`${ORIGIN}/`);
    // Some projects name the item there.
    expect(location((await enter(SECRET, "/#b_1")) as Response)).toBe(`${ORIGIN}/#b_1`);
  });

  test("the agent's key is not the owner key and does not open the pages", async () => {
    const { key } = await people.connecting((await people.identity("me")) as Identity);
    expect(key).not.toContain(SECRET);
    expect((await enter(key ?? "", "/"))?.status).toBe(403);
    const withOwnerKey = get("/mcp", { authorization: `Bearer ${SECRET}` });
    expect(await people.agent(withOwnerKey)).toBeInstanceOf(Response);
  });

  test("nobody can be invited, and the message says what to do", async () => {
    await expect(
      people.call("invite", {
        ...{ person: "me", organization: "home", email: "a@example.com" },
        ...{ about: "Plan", returnTo: ORIGIN },
      }),
    ).rejects.toThrow("Connect Agent Access");
  });

  test("a short owner key is refused at the start", () => {
    expect(() => justMe({ ...options, project: "boards", ownerKey: "short" })).toThrow(/16/);
  });
});

describe("a host app", () => {
  const now = () => 1_800_000_000_000;
  const signInUrl = "https://app.example.com/";
  const people = hostApp({ ...options, project: "boards", secret: SECRET, signInUrl, now });
  const mia: HostPerson = { id: "mia", name: "Mia", organizations: [{ id: "acme", name: "Acme" }] };
  const asked = async (token: string) => people.who(get("/", { authorization: `Bearer ${token}` }));

  test("is believed only for this project, with its secret, and for a short time", async () => {
    expect((await asked(await signHostPerson(SECRET, ORIGIN, mia, { now })))?.person.id).toBe(
      "mia",
    );
    const wrong = [
      await signHostPerson(`${SECRET}?`, ORIGIN, mia, { now }),
      await signHostPerson(SECRET, "https://sites.example.com", mia, { now }),
      await signHostPerson(SECRET, ORIGIN, mia, { now: () => now() - 301_000 }),
      await signHostPerson(SECRET, ORIGIN, mia, { now: () => now() + 60_000 }),
      await signHostPerson(SECRET, ORIGIN, mia, { now, seconds: 90_000 }),
    ];
    for (const token of wrong) expect(await asked(token)).toBeNull();
    const [, body] = (wrong[0] as string).split(".");
    expect(await asked(`${btoa('{"alg":"none"}')}.${body}.`)).toBeNull();
  });

  /** Keeps cookies as browsers do: none that is longer than 4096 characters. */
  function jar() {
    const cookies = new Map<string, string>();
    return {
      cookies,
      header: () => [...cookies].map((each) => each.join("=")).join("; "),
      take(answer: Response | null) {
        for (const each of answer?.headers.getSetCookie() ?? []) {
          const [name = "", value = ""] = (each.split(";")[0] ?? "").split("=");
          if (each.includes("Max-Age=0;")) cookies.delete(name);
          else if (name.length + value.length <= 4096) cookies.set(name, value);
        }
      },
    };
  }
  const inGroups = (count: number): HostPerson => ({
    ...{ id: "mia", name: "Mia" },
    organizations: [
      {
        id: "acme",
        name: "Acme",
        groups: Array.from({ length: count }, () => crypto.randomUUID()),
      },
    ],
  });
  const groupsOf = (person: HostPerson) =>
    person.organizations?.[0]?.groups?.map((group) => `group:${group}`) ?? [];

  test("signs in somebody with hundreds of groups, and somebody else after them", async () => {
    const { cookies, header, take } = jar();
    const sizes: number[] = [];
    // Each comes with the cookies of the one before.
    for (const count of [180, 500, 80, 0, 500]) {
      const person = inGroups(count);
      const token = await signHostPerson(SECRET, ORIGIN, person, { now });
      const form = { token, return: "/b/1" };
      const enter = post("/access/enter", form, { cookie: header() });
      const done = await people.handle(
        count > 200
          ? enter
          : get(`/access/enter?${new URLSearchParams(form)}`, { cookie: header() }),
      );
      expect(location(done as Response)).toBe(`${ORIGIN}/b/1`);
      take(done);
      const who = await people.who(get("/", { cookie: header() }));
      expect(who?.principals.filter((each) => each.startsWith("group:"))).toEqual(groupsOf(person));
      sizes.push(header().length);
    }
    // Servers take 16 KB for all headers together.
    expect(Math.max(...sizes)).toBeLessThan(15_000);
    // Nothing is left of the longer one.
    expect(sizes[3]).toBeLessThan(400);

    const signedIn = header();
    take(await people.handle(post("/access/signout", {}, { cookie: signedIn, origin: ORIGIN })));
    expect([...cookies.keys()]).toEqual([]);
    // No part of it can be changed or left out.
    const parts = signedIn.split("; ");
    for (const [at, part] of parts.entries()) {
      const without = parts.filter((_, other) => other !== at).join("; ");
      expect(await people.who(get("/", { cookie: without }))).toBeNull();
      const middle = (part.indexOf("=") + part.length) >> 1;
      const other = part[middle] === "A" ? "B" : "A";
      const changed = part.slice(0, middle) + other + part.slice(middle + 1);
      const cookie = parts.with(at, changed).join("; ");
      expect(await people.who(get("/", { cookie }))).toBeNull();
    }
  });

  test("refuses a session that servers would not take, and says why", async () => {
    const token = await signHostPerson(SECRET, ORIGIN, inGroups(600), { now });
    const answer = await people.handle(post("/access/enter", { token, return: "/" }));
    expect(answer?.status).toBe(413);
    expect(await answer?.text()).toContain("too many groups");
    expect(answer?.headers.getSetCookie()).toEqual([]);
  });

  test("cannot name somebody so that they pass for another", async () => {
    const id = "acme:mia";
    await expect(
      asked(await signHostPerson(SECRET, ORIGIN, { id, name: "Mia" }, { now })),
    ).rejects.toThrow("incomplete");
  });

  test("an agent without its organization is refused", async () => {
    const agent = { id: "claude", name: "Claude", organization: "gone", scopes: ["read"] as const };
    const token = await signHostPerson(SECRET, ORIGIN, { ...mia, agent }, { now });
    const answer = await people.agent(get("/mcp", { authorization: `Bearer ${token}` }));
    expect(answer).toBeInstanceOf(Response);
  });
});

test("the settings choose exactly one kind of people", () => {
  const all = { ...options, project: "boards" };
  const access = {
    ...{ AGENT_ACCESS_URL: "https://a.example", AGENT_ACCESS_ID: "project_a" },
    AGENT_ACCESS_SECRET: "s",
  };
  const host = { HOST_APP_SECRET: SECRET, HOST_APP_URL: "https://app.example.com/" };
  expect(readPeople(access, all).kind).toBe("access");
  expect(readPeople(host, all).kind).toBe("host");
  expect(readPeople({ OWNER_KEY: SECRET }, all).kind).toBe("me");
  expect(() => readPeople({}, all)).toThrow("OWNER_KEY");
  expect(() => readPeople({ ...access, OWNER_KEY: SECRET }, all)).toThrow("only one");
  expect(() => readPeople({ HOST_APP_SECRET: SECRET }, all)).toThrow("HOST_APP_URL");
});
