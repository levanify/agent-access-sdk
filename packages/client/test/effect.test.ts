/** What programs on Effect rely on: the services, what they refuse, and how they close. */
import { AsyncLocalStorage } from "node:async_hooks";
import { ConfigProvider, Effect, Exit, Fiber, Layer, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { expect, test, vi } from "vitest";
import {
  Access,
  type AgentIdentity,
  answerSharing,
  Caller,
  enterAgent,
  enterPerson,
  type Identity,
  layer,
  layerAccess,
  layerFrom,
  layerHostApp,
  layerJustMe,
  People,
  Principal,
  Role,
  Scope,
  type Share,
  signHostPerson,
  Trace,
} from "../src/effect/index.ts";
import { pretendPeople } from "../src/effect/testing.ts";
import { AccessError, connectAccess, type Operation } from "../src/index.ts";
import { pretendPeople as withPromises } from "../src/testing.ts";

const ORIGIN = "https://boards.example.com";
const project = {
  ...{ origin: ORIGIN, resource: `${ORIGIN}/mcp`, scopes: ["read", "write"] as const },
};
const settings = { url: "https://access.example.com", id: "project_a", secret: Redacted.make("s") };
const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(ORIGIN + path, { headers });
const mia: Identity = {
  person: { id: "usr_1", name: "Mia", email: "mia@example.com", confirmed: true },
  ...{ organizations: [], principals: ["person:usr_1"], signedOutAt: null },
};
const claude: AgentIdentity = {
  ...{ ...mia, agent: { id: "con_1", name: "Claude" }, scopes: ["read"], organization: "org_1" },
};

/** Agent Access that answers with this, under a clock that only a test moves. */
const answering = (answer: (path: string, init?: RequestInit) => Promise<Response>) =>
  layerAccess({
    ...{ ...project, ...settings },
    fetch: (input, init) => answer(new URL(String(input)).pathname, init),
  }).pipe(Layer.provideMerge(TestClock.layer()));

test("an action learns who called, from an agent or from a person", async () => {
  const pretend = pretendPeople(project);
  const acme = pretend.organization("Acme");
  const { id, cookie } = pretend.person("Mia", acme);
  const authorization = `Bearer ${pretend.allow(id, { organization: acme, scopes: ["read"] })}`;
  const who = Effect.map(Caller, ({ person, organization, agent, scopes }) => ({
    ...{ person: person.id, organization, agent: agent?.name ?? null, scopes },
  }));
  const program = Effect.gen(function* () {
    const byAgent = yield* enterAgent(get("/mcp", { authorization }));
    const byPerson = yield* enterPerson(get("/api", { cookie }), acme);
    yield* byAgent.record({ action: "read_board", outcome: "ok" });
    expect(byPerson).not.toHaveProperty("record");
    return [
      yield* Effect.provideContext(who, byAgent.services),
      yield* Effect.provideContext(who, byPerson.services),
      yield* Effect.provide(who, pretend.calledBy(id)),
    ];
  });
  expect(await Effect.runPromise(Effect.provide(program, pretend.layer))).toEqual([
    { person: id, organization: acme, agent: "Claude", scopes: ["read"] },
    { person: id, organization: acme, agent: null, scopes: ["read", "write"] },
    { person: id, organization: null, agent: null, scopes: ["read", "write"] },
  ]);
  expect(pretend.actions).toEqual([
    { action: "read_board", outcome: "ok", trace: null, person: id, organization: acme },
  ]);
});

test("nobody gets a caller without signing in, nor in the organization of others", async () => {
  const pretend = pretendPeople(project);
  const { cookie } = pretend.person("Mia", pretend.organization("Acme"));
  const other = pretend.organization("Other");
  const failure = <A, E>(effect: Effect.Effect<A, E, People>) =>
    Effect.runPromise(Effect.flip(Effect.provide(effect, pretend.layer)));
  expect(await failure(enterPerson(get("/api")))).toMatchObject({
    ...{ _tag: "NotSignedIn", status: 401, code: "unauthorized" },
  });
  expect(await failure(enterPerson(get("/api", { cookie }), other))).toMatchObject({
    ...{ _tag: "AccessRefused", status: 403, code: "forbidden" },
  });
  const refused = await failure(enterAgent(get("/mcp", { authorization: "Bearer no" })));
  if (refused._tag !== "Respond") throw refused;
  expect(refused.response.status).toBe(401);
  expect(refused.response.headers.get("www-authenticate")).toBe("Bearer");
  expect(await refused.response.json()).toEqual({ error: "invalid_token" });
});

test.each([
  ["cannot be reached", () => Promise.reject(new TypeError("fetch failed"))],
  ["is being restarted", async () => new Response("", { status: 503 })],
])("a question is asked again after 200 ms, and only once, when Access %s", async (_, fails) => {
  const asked: string[] = [];
  const broken = answering(async (path) => {
    asked.push(path);
    return asked.length === 1 || asked.length > 2 ? fails() : Response.json(mia);
  });
  const program = Effect.gen(function* () {
    const people = yield* People;
    const asking = yield* Effect.forkChild(people.identity("usr_1"));
    yield* TestClock.adjust("199 millis");
    expect(asked).toEqual(["/v1/identity"]);
    yield* TestClock.adjust("1 millis");
    expect(yield* Fiber.join(asking)).toEqual(mia);
    expect(asked).toEqual(["/v1/identity", "/v1/identity"]);
    // Somebody else, while it stays away.
    const other = yield* Effect.forkChild(Effect.flip(people.identity("usr_2")));
    yield* TestClock.adjust("1 minute");
    expect(yield* Fiber.join(other)).toMatchObject({ _tag: "AccessUnreachable" });
    expect(asked).toHaveLength(4);
  });
  await Effect.runPromise(Effect.provide(program, broken));
});

// Cloudflare Workers stop a request that goes on in the place of another one.
test("who waits for the question of another request goes on as itself", async () => {
  const place = new AsyncLocalStorage<string>();
  const slow = layerAccess({
    ...{ ...project, ...settings },
    fetch: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json(mia);
    },
  });
  const program = Effect.gen(function* () {
    const people = yield* People;
    const ask = Effect.map(people.identity("usr_1"), () => place.getStore());
    return yield* Effect.promise(() =>
      Promise.all(["a", "b"].map((name) => place.run(name, () => Effect.runPromise(ask)))),
    );
  });
  expect(await Effect.runPromise(Effect.provide(program, slow))).toEqual(["a", "b"]);
});

test.each(["reserve", "settle", "invite"] as const)("%s is never asked twice", async (name) => {
  const asked: string[] = [];
  const broken = answering(async (path) => {
    asked.push(path);
    return new Response("", { status: 503 });
  });
  const program = Effect.gen(function* () {
    const people = yield* People;
    if (name === "invite")
      return yield* people.call("invite", {
        ...{ person: "usr_1", organization: "org_1", email: "a@example.com" },
        ...{ about: "Plan", returnTo: ORIGIN },
      });
    const { credits } = people;
    if (!credits) return yield* Effect.die("Work costs something here.");
    if (name === "settle") return yield* credits.settle({ id: "r", credits: 1 });
    return yield* credits.reserve({
      ...{ organization: "org_1", person: null, reference: "r", what: "Image" },
      ...{ credits: 1, minutes: 5 },
    });
  });
  const error = await Effect.runPromise(Effect.flip(Effect.provide(program, broken)));
  expect(error).toMatchObject({ _tag: "AccessUnreachable", status: 502, code: "upstream" });
  expect(asked).toEqual([`/v1/${name}`]);
});

/** Answers with its head, and never with the rest. */
const halfAnswer = () =>
  new Response(new ReadableStream({ start: (it) => it.enqueue(new TextEncoder().encode("{")) }));

test.each([
  ["nothing comes", () => new Promise<Response>(() => {})],
  ["only the start of the answer comes", async () => halfAnswer()],
])("nobody waits longer than ten seconds when %s, and the request ends", async (_, answer) => {
  const signals: (AbortSignal | null | undefined)[] = [];
  const silent = answering((_, init) => {
    signals.push(init?.signal);
    return answer();
  });
  const program = Effect.gen(function* () {
    const access = yield* Access;
    const asking = yield* Effect.forkChild(Effect.flip(access.identity("usr_1")));
    const sending = yield* Effect.forkChild(Effect.flip(access.send("/jwks", {})));
    yield* TestClock.adjust("9999 millis");
    expect([asking, sending].map((fiber) => fiber.pollUnsafe())).toEqual([undefined, undefined]);
    yield* TestClock.adjust("1 millis");
    expect(yield* Fiber.join(asking)).toMatchObject({ _tag: "AccessUnreachable" });
    expect(yield* Fiber.join(sending)).toMatchObject({ _tag: "AccessUnreachable" });
  });
  await Effect.runPromise(Effect.provide(program, silent));
  expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
});

test("an answer that is not one is refused, once and without asking again", async () => {
  const asked: string[] = [];
  const odd = answering(async (path) => {
    asked.push(path);
    return Response.json({ ...mia, principals: undefined });
  });
  const program = Effect.flatMap(People, (people) => Effect.flip(people.identity("usr_1")));
  expect(await Effect.runPromise(Effect.provide(program, odd))).toMatchObject({
    ...{ _tag: "AccessUnreachable", status: 502, code: "upstream" },
  });
  expect(asked).toEqual(["/v1/identity"]);
});

/** Everything that an answer has, with a field and a word more wherever a newer server may add one. */
test("what a newer server adds is no mistake, in any answer", async () => {
  const more = { since: "0.9" };
  const rules = { shareOutside: true, sharePublicly: false, ...more };
  const person = { ...mia.person, ...more };
  const newer = {
    ...{ ...mia, ...more, person, principals: ["team:new"] },
    organizations: [{ id: "org_1", name: "Acme", role: "auditor", rules, ...more }],
  };
  const pass = { token: "pass_1", expiresAt: "2027-01-01T00:00:00.000Z", ...more };
  const scopes = ["read", "comment"];
  const listed = {
    ...{ principal: "team:new", kind: "team", name: "New", detail: "", waiting: false },
    ...{ organization: null, ...more },
  };
  const answers: { [Name in Operation]: unknown } = {
    identity: newer,
    agent: {
      ...{ ...newer, scopes, organization: "org_1", kit: { personal: false, ...more } },
      agent: { id: "con_1", name: "Claude", ...more },
    },
    ...{ rules, pass, search: [listed], describe: [listed] },
    products: [
      { handle: "boards", name: "Boards", resource: "", personal: false, scopes, pass, ...more },
    ],
    members: [{ principal: "team:new", people: [person], more: false, ...more }],
    reachable: [
      ...[{ name: "Boards", resource: "", scopes, allowed: null, ...more }],
      { name: "Sites", resource: "", scopes, allowed: { organization: null, scopes, ...more } },
    ],
    invite: { listed, url: null, emailed: true, ...more },
    ...{ record: more, reserve: { id: "use_1", available: null, ...more } },
    settle: { available: 2, ...more },
  };
  const access = connectAccess(
    { ...settings, secret: "s" },
    {
      fetch: async (input) => Response.json(answers[String(input).split("/").at(-1) as Operation]),
    },
  );
  expect(await access.identity("usr_1")).toEqual(newer);
  expect(await access.rules("org_1")).toEqual(rules);
  expect(await access.pass("usr_1", "")).toEqual(pass);
  const { identity: _, rules: __, pass: ___, ...others } = answers;
  for (const [name, answer] of Object.entries(others))
    expect(await access.call(name as "agent", { token: "t" }), name).toEqual(answer);
});

test("what went wrong never shows the project's secret", async () => {
  const program = Effect.flatMap(People, (people) => Effect.flip(people.identity("usr_1")));
  const broken = layerAccess({
    ...{ ...project, ...settings, secret: Redacted.make("top-secret") },
    fetch: async () => new Response("", { status: 500 }),
  });
  const error = await Effect.runPromise(Effect.provide(program, broken));
  const { inspect } = await import("node:util");
  for (const text of [inspect(error, { depth: 20 }), JSON.stringify(error)]) {
    expect(text).not.toContain("top-secret");
    expect(text).not.toContain(btoa("project_a:top-secret"));
  }
});

test("a program that ends has said what its agents did", async () => {
  const got: string[] = [];
  const taking = answering(async (_, init) => {
    got.push(String(init?.body));
    return Response.json({});
  });
  await Effect.runPromise(
    Effect.provide(
      Effect.flatMap(People, (people) => people.record(claude, { action: "edit", outcome: "ok" })),
      taking,
    ),
  );
  expect(got).toHaveLength(1);
  expect(got[0]).toContain('"action":"edit"');
});

test("a program ends after five seconds when Access does not answer, and nothing goes on", async () => {
  vi.useFakeTimers();
  const signals: (AbortSignal | null | undefined)[] = [];
  const silent = layerAccess({
    ...{ ...project, ...settings },
    fetch: (_, init) => {
      signals.push(init?.signal);
      return new Promise(() => {});
    },
  });
  const ending = Effect.runPromiseExit(
    Effect.provide(
      Effect.flatMap(People, (people) => people.record(claude, { action: "edit", outcome: "ok" })),
      silent,
    ),
  );
  let ended = false;
  void ending.then(() => {
    ended = true;
  });
  await vi.advanceTimersByTimeAsync(4_900);
  expect(ended).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(ended).toBe(true);
  expect(Exit.isSuccess(await ending)).toBe(true);
  expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

test("the settings choose one kind of people, and say what is wrong", async () => {
  const kind = (env: Record<string, string>) =>
    Effect.map(People, (people) => people.kind).pipe(
      Effect.provide(
        layer({ ...project, project: "boards" }).pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
        ),
      ),
      Effect.catchTag("WrongSettings", ({ message }) => Effect.succeed(message)),
      Effect.runPromise,
    );
  const access = {
    ...{ AGENT_ACCESS_URL: "https://a.example", AGENT_ACCESS_ID: "project_a" },
    AGENT_ACCESS_SECRET: "s",
  };
  const OWNER_KEY = "a key of sixteen characters";
  expect(await kind(access)).toBe("access");
  expect(await kind({ OWNER_KEY })).toBe("me");
  expect(await kind({ OWNER_KEY, AGENT_ACCESS_URL: "" })).toBe("me");
  expect(await kind({ OWNER_KEY: "short" })).toContain("16");
  expect(await kind({ ...access, OWNER_KEY })).toContain("only one");
  expect(await kind({ AGENT_ACCESS_ID: "project_a" })).toContain("AGENT_ACCESS_URL");
  expect(await kind({})).toContain("OWNER_KEY");
});

test("a project shares in its own transaction, and its own failures stay its own", async () => {
  const pretend = pretendPeople(project);
  const acme = pretend.organization("Acme");
  const kim = pretend.person("Kim", acme);
  const lee = pretend.person("Lee", acme);
  let shares: readonly Share[] = [{ principal: kim.in(acme), role: "owner" }];
  class Full {
    readonly _tag = "Full";
  }
  const ask = (put: "works" | "full", role = "editor") =>
    Effect.gen(function* () {
      const people = yield* People;
      const by = (yield* people.who(get("/", { cookie: kim.cookie }))) as Identity;
      const request = new Request(`${ORIGIN}/b/1/sharing`, {
        ...{ method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" } },
        body: JSON.stringify({ principal: lee.in(acme), role }),
      });
      return yield* answerSharing(people, request, by, {
        ...{ name: "Plan", url: `${ORIGIN}/b/1`, organization: acme },
        roles: ["viewer", "editor", "owner"],
        list: Effect.sync(() => shares),
        put: (share, check) =>
          put === "full"
            ? Effect.fail(new Full())
            : Effect.map(Effect.fromResult(check(shares)), () => {
                shares = [...shares, share];
              }),
        remove: () => Effect.void,
      });
    }).pipe(Effect.provide(pretend.layer));
  expect((await Effect.runPromise(ask("works"))).status).toBe(200);
  expect(shares).toHaveLength(2);
  expect((await Effect.runPromise(ask("works", "king"))).status).toBe(400);
  expect(await Effect.runPromise(Effect.flip(ask("full")))).toBeInstanceOf(Full);
});

test("the people of promises serve a program on Effect, as they are at that moment", async () => {
  const people = withPromises(project);
  const acme = people.organization("Acme");
  const { id, cookie } = people.person("Mia", acme);
  const run = <A, E>(effect: Effect.Effect<A, E, People>) =>
    Effect.runPromise(Effect.provide(effect, layerFrom(people)));
  const who = Effect.flatMap(People, (each) => each.who(get("/", { cookie })));
  expect((await run(who))?.person.id).toBe(id);
  const refused = await run(Effect.flip(enterAgent(get("/mcp"))));
  expect(refused).toMatchObject({ _tag: "Respond", response: { status: 401 } });
  people.away = true;
  expect(await run(Effect.flip(who))).toMatchObject({ _tag: "AccessUnreachable", status: 502 });
  people.who = async () => {
    throw new AccessError("too_many", "Later.");
  };
  expect(await run(Effect.flip(who))).toMatchObject({ _tag: "AccessRefused", code: "too_many" });
  people.who = async () => {
    throw new RangeError("a bug");
  };
  await expect(run(who)).rejects.toThrow(RangeError);
});

test("one person holds the owner key, and an app vouches for its own people", async () => {
  const ownerKey = Redacted.make("a key of sixteen characters");
  const secret = Redacted.make("0123456789abcdef0123456789abcdef");
  const kind = Effect.map(People, (people) => people.kind);
  const app = { ...project, project: "boards", secret, signInUrl: "https://app.example/in" };
  expect(
    await Effect.runPromise(
      Effect.provide(kind, layerJustMe({ ...project, project: "boards", ownerKey })),
    ),
  ).toBe("me");
  const program = Effect.gen(function* () {
    const message = yield* signHostPerson(secret, ORIGIN, {
      ...{ id: "u1", name: "Mia", organizations: [{ id: "acme", name: "Acme" }] },
      agent: { id: "a1", name: "Claude", scopes: ["read"], organization: "acme" },
    });
    const { services } = yield* enterAgent(get("/mcp", { authorization: `Bearer ${message}` }));
    return yield* Effect.provideContext(Caller, services);
  });
  expect(await Effect.runPromise(Effect.provide(program, layerHostApp(app)))).toMatchObject({
    ...{ agent: { name: "Claude" }, organization: "acme", scopes: ["read"] },
  });
});

test("a gateway has the bare connection, and stored words are checked", async () => {
  const identity = Effect.flatMap(Access, (access) => access.identity("usr_1"));
  const fetch = async () => Response.json(mia);
  expect(
    await Effect.runPromise(Effect.provide(identity, Access.layer({ ...settings, fetch }))),
  ).toEqual(mia);
  const traces: (string | null)[] = [];
  const both = layerAccess({
    ...{ ...project, ...settings },
    fetch: async (_, init) => {
      traces.push(new Headers(init?.headers).get("x-kit-trace"));
      return Response.json([]);
    },
  });
  const trace = "0195f1a0-0000-7000-8000-000000000001";
  const input = { token: "t" };
  const ask = Effect.flatMap(Access, (access) => access.call("products", input));
  await Effect.runPromise(
    Effect.gen(function* () {
      expect((yield* People).kind).toBe("access");
      yield* ask;
      yield* Effect.provideService(ask, Trace, trace);
      yield* Effect.provideService(ask, Trace, "Mia's notes");
    }).pipe(Effect.provide(both)),
  );
  expect(traces).toEqual([null, trace, null]);
  expect([Principal, Role, Scope].map((schema) => Schema.is(schema)("person:usr_1"))).toEqual([
    ...[true, false, false],
  ]);
  expect(Schema.is(Role)("owner") && Schema.is(Scope)("write")).toBe(true);
});
