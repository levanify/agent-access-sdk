/**
 * Every operation of both APIs: by whoever may not call it, twice, and after somebody lost what it is
 * about. The compiler refuses an operation without a row here.
 */
import type {
  Api,
  ErrorCode,
  Failure,
  Operation,
  OperatorApi,
  OperatorOperation,
} from "@agent-access/client";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { type Cast, cast, stored } from "./cast.ts";
import { acceptAsNew, idOf, OWNER_KEY } from "./support.ts";

type ProjectName = keyof Cast["projects"];
/** What it answers: the code of a refusal, or what is in it. */
type Answer = ErrorCode | object;

interface Example<Input> {
  /** The project that sends it. */
  by: ProjectName;
  input(c: Cast): Input;
  answer(c: Cast): Answer;
  /** From another project that is connected here. `same` as from the right one. */
  others: "same" | ErrorCode | ((c: Cast) => Answer);
  /** When Mia left the organization, or was removed from the server. */
  left: (c: Cast) => Answer;
  removed?: (c: Cast) => Answer;
  /** When she removed her agents. Like `answer` where it is left out. */
  took?: (c: Cast) => Answer;
  /** About an organization that she is not in. Left out where the input names none. */
  elsewhere?: (c: Cast) => Answer;
  /** Leaves something new behind each time. */
  adds?: true;
}

const record = {
  ...{ id: "0f8fad5b-d9cb-469f-a165-70867728950e", at: "2026-01-01T00:00:00.000Z", trace: null },
  ...{ connection: "con_1", action: "edit_board", item: "board_1", ms: 12 },
  outcome: "ok" as const,
};
const work = { reference: "turn-2", what: "Work", credits: 5, minutes: 30 };
const memberOf = (c: Cast) => `member:${c.acme}:${c.ids.mia}` as const;

const PROJECT_API: { [Name in Operation]: Example<Api[Name]["input"]> } = {
  identity: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ person: c.ids.mia }),
    answer: (c) => ({
      person: { id: c.ids.mia, name: "Mia", email: "mia@example.com" },
      organizations: [{ id: c.acme, role: "member" }],
      principals: [
        ...[`person:${c.ids.mia}`, memberOf(c), `organization:${c.acme}`, `group:${c.group}`],
      ],
    }),
    left: (c) => ({ organizations: [], principals: [`person:${c.ids.mia}`] }),
    removed: () => "not_found",
  },
  agent: {
    ...{ by: "boards", others: "not_found" },
    input: (c) => ({ token: c.agent.access_token }),
    answer: (c) => ({
      ...{ person: { id: c.ids.mia }, organization: c.acme, scopes: ["read", "write"] },
      principals: [memberOf(c), `organization:${c.acme}`, `group:${c.group}`],
    }),
    left: () => "not_found",
    took: () => "not_found",
  },
  search: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ person: c.ids.mia, organization: c.acme, text: "noa" }),
    answer: (c) => [{ principal: `member:${c.acme}:${c.ids.noa}`, detail: "noa@example.com" }],
    left: () => [],
    elsewhere: () => [],
  },
  describe: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ principals: [memberOf(c), "everyone"] }),
    answer: (c) => [
      { name: "Mia", detail: "mia@example.com", organization: c.acme },
      { name: "Everyone" },
    ],
    left: () => [
      { name: "Mia", detail: "No longer has access", organization: null },
      { name: "Everyone" },
    ],
    removed: () => [{ name: "Removed person", organization: null }, { name: "Everyone" }],
  },
  members: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ principals: [`group:${c.group}`, memberOf(c)] }),
    answer: (c) => [{ people: [{ id: c.ids.mia }] }, { people: [{ id: c.ids.mia }] }],
    left: () => [{ people: [] }, { people: [] }],
  },
  rules: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ organization: c.acme }),
    answer: () => ({ shareOutside: true, sharePublicly: true }),
    left: () => ({ shareOutside: true }),
    elsewhere: () => ({ shareOutside: true }),
  },
  invite: {
    // An address on another host would let one project send people to another in its name.
    ...{ by: "boards", others: "invalid", adds: true },
    input: (c) => ({
      ...{ person: c.ids.mia, organization: c.acme, email: "guest@example.com", about: "Plan" },
      returnTo: `${c.projects.boards.origin}/b/1`,
    }),
    answer: (c) => ({ listed: { kind: "invite", waiting: true, organization: c.acme } }),
    left: () => "not_found",
    elsewhere: () => "not_found",
  },
  reachable: {
    by: "harness",
    // She allowed them nothing.
    others: () => [{ allowed: null }, { allowed: null }, { allowed: null }],
    input: (c) => ({ person: c.ids.mia }),
    answer: (c) => [
      { name: "Agent Kit", allowed: null },
      { name: "Boards", allowed: { organization: c.acme, scopes: ["read", "write"] } },
      { name: "Sites", allowed: null },
    ],
    left: () => [{ allowed: null }, { allowed: null }, { allowed: null }],
    took: () => [{ allowed: null }, { allowed: null }, { allowed: null }],
  },
  pass: {
    ...{ by: "harness", others: "forbidden", adds: true },
    input: (c) => ({ person: c.ids.mia, resource: c.projects.boards.resource }),
    answer: () => ({ token: expect.stringMatching(/^pass_/) }),
    left: () => "forbidden",
    took: () => "forbidden",
  },
  products: {
    ...{ by: "kit", others: "forbidden", adds: true },
    input: (c) => ({ token: c.inKit.access_token }),
    answer: () => [
      { handle: "boards", personal: false, scopes: ["read", "write"] },
      { handle: "sites", personal: false, scopes: ["read", "write"] },
    ],
    left: () => [],
    took: () => [],
  },
  record: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ actions: [{ ...record, organization: c.acme, person: c.ids.mia }] }),
    // Also what an agent did just before that is worth knowing.
    ...{ answer: () => ({}), left: () => ({}), elsewhere: () => ({}) },
  },
  reserve: {
    ...{ by: "boards", others: "same" },
    input: (c) => ({ ...work, organization: c.acme, person: c.ids.mia }),
    answer: () => ({ id: expect.stringMatching(/^use_/), available: 90 }),
    left: () => "forbidden",
    elsewhere: () => "forbidden",
  },
  settle: {
    ...{ by: "boards", others: "not_found" },
    input: (c) => ({ id: c.reservation.id, credits: 2 }),
    // The work was done, whoever is still there.
    ...{ answer: () => ({ available: 98 }), left: () => ({ available: 98 }) },
  },
};
const OPERATIONS = Object.entries(PROJECT_API) as [Operation, Example<never>][];

const project = {
  ...{ name: "Tables", url: "https://tables.example.com", scopes: ["read", "write"] },
  callback: "https://tables.example.com/access/callback",
  resource: "https://tables.example.com/mcp",
} satisfies Partial<OperatorApi["connect"]["input"]>;

const accepts = async (c: Cast, by: { id: string; secret: string }) =>
  (await c.world.ask(by, "describe", { principals: [] })).ok;

interface OperatorExample<Input, Output> {
  input(c: Cast): Input;
  answer(c: Cast): Answer;
  /** What is different afterwards, seen from somewhere else. */
  proof?(c: Cast, made: Output): Promise<void>;
  /** The second time. The same where it is left out. */
  again?: Answer;
  /** About something that is not there. Left out where the input names nothing. */
  unknown?: [Input, Answer];
  /** Works before anybody runs the server. */
  early?: true;
  adds?: true;
}
const OPERATOR_API: {
  [Name in OperatorOperation]: OperatorExample<
    OperatorApi[Name]["input"],
    OperatorApi[Name]["output"]
  >;
} = {
  server: {
    input: () => ({}),
    answer: (c) => ({
      operator: { email: "olive@example.com" },
      organizations: [{ id: c.acme }, { id: c.elsewhere }],
      projects: [{ kind: "gateway" }, { handle: "boards" }, {}, { handle: "sites" }],
      permits: expect.arrayContaining(
        [c.projects.boards, c.projects.sites].map(({ id }) => ({
          ...{ project: id, principal: `organization:${c.acme}`, scopes: ["read", "write"] },
        })),
      ),
    }),
    early: true,
  },
  begin: {
    input: () => ({ name: "Somebody else", email: "else@example.com" }),
    answer: () => ({ name: "Olive Owner", email: "olive@example.com" }),
    early: true,
  },
  organization: {
    input: () => ({ name: "New" }),
    answer: () => ({ id: expect.stringMatching(/^org_/) }),
    proof: async (c, { id }) =>
      expect(await c.olive.page(`/organizations/${id}/overview`)).toContain("<h1>New</h1>"),
    adds: true,
  },
  invite: {
    input: (c) => ({ organization: c.acme, email: "kim@example.com", role: "member" }),
    answer: () => ({ url: expect.stringContaining("/invitations/"), emailed: false }),
    async proof(c, { url }) {
      const kim = await acceptAsNew(c.world, url, "Kim");
      const person = await idOf(kim, c.projects.boards);
      const { organizations } = await c.world.call(c.projects.boards, "identity", { person });
      expect(organizations).toMatchObject([{ id: c.acme, role: "member" }]);
    },
    unknown: [{ organization: "org_x", email: "kim@example.com", role: "admin" }, "not_found"],
    adds: true,
  },
  connect: {
    input: () => project,
    answer: () => ({ secret: expect.stringMatching(/^secret_/) }),
    proof: async (c, made) => expect(await accepts(c, made)).toBe(true),
    again: "conflict",
  },
  update: {
    input: (c) => ({ ...project, id: c.projects.sites.id }),
    answer: () => ({}),
    async proof(c) {
      const { projects } = (await c.world.operate("server", {})) as OperatorApi["server"]["output"];
      expect(projects.find(({ id }) => id === c.projects.sites.id)).toMatchObject({
        ...{ name: "Tables", callback: project.callback, resource: project.resource },
      });
    },
    unknown: [{ ...project, id: "project_x" }, "not_found"],
    // The time of the change.
    adds: true,
  },
  secret: {
    input: (c) => ({ id: c.projects.sites.id }),
    answer: () => ({ secret: expect.stringMatching(/^secret_/) }),
    async proof(c, { secret }) {
      const { id, secret: old } = c.projects.sites;
      expect([await accepts(c, { id, secret }), await accepts(c, { id, secret: old })]).toEqual([
        ...[true, false],
      ]);
    },
    unknown: [{ id: "project_x" }, "not_found"],
    adds: true,
  },
  disconnect: {
    input: (c) => ({ id: c.projects.sites.id }),
    answer: () => ({}),
    proof: async (c) => expect(await accepts(c, c.projects.sites)).toBe(false),
    unknown: [{ id: "project_x" }, {}],
  },
  permit: {
    input: (c) => ({
      ...{ project: c.projects.boards.id, principal: `group:${c.group}`, scopes: ["read"] },
    }),
    answer: () => ({}),
    async proof(c) {
      // Mia is in that group, and everybody may do more already.
      await c.world.permit(c.projects.boards, `organization:${c.acme}`, []);
      const { access_token: token } = c.inKit;
      const products = await c.world.call(c.projects.kit, "products", { token });
      expect(products[0]).toMatchObject({ handle: "boards", scopes: ["read"] });
    },
    unknown: [
      { project: "project_x", principal: "organization:org_x", scopes: ["read"] },
      "not_found",
    ],
    // The activity says it each time.
    adds: true,
  },
  standard: {
    input: (c) => ({ project: c.projects.boards.id, scopes: ["read"], existing: true }),
    answer: () => ({}),
    async proof(c) {
      const { id } = (await c.world.operate("organization", { name: "New" })) as { id: string };
      const { permits = [] } = (await c.world.operate(
        "server",
        {},
      )) as OperatorApi["server"]["output"];
      const of = (organization: string) =>
        permits.find(
          ({ project, principal }) =>
            project === c.projects.boards.id && principal === `organization:${organization}`,
        )?.scopes;
      // Acme had more already, and keeps it.
      expect([of(id), of(c.elsewhere), of(c.acme)]).toEqual([
        ...[["read"], ["read"], ["read", "write"]],
      ]);
    },
    unknown: [{ project: "project_x", scopes: ["read"] }, "not_found"],
  },
  actions: {
    input: (c) => ({ organization: c.acme }),
    answer: () => ({ actions: [], next: "" }),
    unknown: [{ organization: "org_x" }, { actions: [], next: "" }],
    early: true,
  },
};
const OPERATOR = Object.entries(OPERATOR_API) as [
  OperatorOperation,
  OperatorExample<never, never>,
][];

let c: Cast;
beforeAll(async () => {
  c = await cast();
});
afterEach(() => c.reset());

/** Tries are counted, and a connection notes when it was used last. */
const contents = async () => {
  await Promise.all(c.world.deferred.splice(0));
  const { connections, ...rest } = await stored(c.db, ["attempts"]);
  return { ...rest, connections: connections?.map((row) => ({ ...row, last_used_at: null })) };
};
const read = async (response: Response): Promise<Answer> => {
  const body = (await response.json()) as object | Failure;
  return "error" in body ? body.error.code : body;
};
const ask = async (by: ProjectName, name: Operation, input: unknown) =>
  read(await c.world.ask(c.projects[by], name, input));
const operate = async (name: OperatorOperation, input: unknown) =>
  read(
    await c.world.fetch(`/v1/operator/${name}`, {
      ...{ method: "POST", body: JSON.stringify(input) },
      headers: { authorization: `Bearer ${OWNER_KEY}` },
    }),
  );
const isLike = (found: Answer, wanted: Answer) =>
  typeof wanted === "string" ? expect(found).toBe(wanted) : expect(found).toMatchObject(wanted);

describe.each(OPERATIONS)("POST /v1/%s", (name, example) => {
  test("answers its project, and the same again", async () => {
    const input = example.input(c);
    isLike(await ask(example.by, name, input), example.answer(c));
    const once = await contents();
    isLike(await ask(example.by, name, input), example.answer(c));
    if (!example.adds) expect(await contents()).toEqual(once);
  });

  test("answers another project only what is its own", async () => {
    for (const other of Object.keys(c.projects) as ProjectName[]) {
      if (other === example.by) continue;
      const { others } = example;
      const wanted =
        typeof others === "function" ? others(c) : others === "same" ? example.answer(c) : others;
      const before = await contents();
      isLike(await ask(other, name, example.input(c)), wanted);
      if (typeof wanted === "string") expect(await contents()).toEqual(before);
      await c.reset();
    }
  });

  test("answers nobody who is not a project, and changes nothing for them", async () => {
    const { boards, sites } = c.projects;
    const own = c.projects[example.by];
    const basic = (id: string, secret: string) => `Basic ${btoa(`${id}:${secret}`)}`;
    const { secret } = (await c.world.operate("secret", { id: sites.id })) as { secret: string };
    const gone = await c.world.project("Gone");
    await c.world.operate("disconnect", { id: gone.id });
    const before = await contents();
    for (const authorization of [
      undefined,
      basic(own.id, ""),
      basic(own.id, "secret_x"),
      basic(own.id, own.id === boards.id ? c.projects.kit.secret : boards.secret),
      // The one before the new one, and that of a project that is not connected any more.
      basic(sites.id, sites.secret),
      basic(gone.id, gone.secret),
      `Bearer ${own.secret}`,
      `Bearer ${OWNER_KEY}`,
      `Bearer ${c.agent.access_token}`,
      basic(own.id, `${own.secret}:x`).slice(0, -6),
    ]) {
      const response = await c.world.fetch(`/v1/${name}`, {
        ...{ method: "POST", body: JSON.stringify(example.input(c)) },
        headers: authorization ? { authorization } : {},
      });
      expect(response.status, authorization).toBe(401);
    }
    expect(await contents()).toEqual(before);
    expect((await c.world.ask({ id: sites.id, secret }, "describe", { principals: [] })).ok).toBe(
      true,
    );
  });

  test("gives no more than what somebody still has", async () => {
    const { left, removed = left, took = example.answer, elsewhere } = example;
    await c.ada.submit(`/organizations/${c.acme}/people`, "remove", { person: c.ids.mia });
    isLike(await ask(example.by, name, example.input(c)), left(c));
    await c.reset();
    await c.olive.submit("/server/people", "remove", { person: c.ids.mia });
    isLike(await ask(example.by, name, example.input(c)), removed(c));
    await c.reset();
    for (const id of await c.connections()) await c.mia.submit("/agents", "remove", { id });
    isLike(await ask(example.by, name, example.input(c)), took(c));
    await c.reset();
    const other = { ...c, acme: c.elsewhere };
    if (elsewhere) isLike(await ask(example.by, name, example.input(other)), elsewhere(other));
  });

  test("refuses what it does not understand", async () => {
    const before = await contents();
    for (const input of [{}, [], null, "x", { person: 1, token: 1, id: 1, principals: 1 }])
      expect(await ask(example.by, name, input)).toBe("invalid");
    expect((await c.world.fetch(`/v1/${name}`)).status).toBe(405);
    expect(await contents()).toEqual(before);
  });
});

describe.each(OPERATOR)("POST /v1/operator/%s", (name, example) => {
  test("does it for whoever runs the server, and says the same again", async () => {
    const input = example.input(c);
    isLike(await operate(name, input), example.answer(c));
    const once = await contents();
    isLike(await operate(name, input), example.again ?? example.answer(c));
    if (!example.adds) expect(await contents()).toEqual(once);
    await c.reset();
    await example.proof?.(c, (await c.world.operate(name, example.input(c))) as never);
  });

  test("answers nobody else, and changes nothing for them", async () => {
    const { id, secret } = c.projects.kit;
    const before = await contents();
    for (const authorization of [
      undefined,
      "Bearer wrong",
      `Bearer ${OWNER_KEY}x`,
      `Basic ${btoa(`${id}:${secret}`)}`,
      `Basic ${btoa(`olive@example.com:${OWNER_KEY}`)}`,
      `Bearer ${secret}`,
      `Bearer ${c.agent.access_token}`,
      `Bearer ${c.key}`,
    ]) {
      const init = { method: "POST", body: JSON.stringify(example.input(c)) };
      const headers = authorization ? { authorization } : undefined;
      const path = `/v1/operator/${name}`;
      // The browser of whoever runs the server does not help: a page elsewhere could use it.
      const answers = [
        await c.world.fetch(path, { ...init, ...(headers && { headers }) }),
        await c.olive.send(path, { ...init, ...(headers && { headers }) }),
      ];
      expect(answers.map(({ status }) => status)).toEqual([401, 401]);
    }
    expect(await contents()).toEqual(before);
  });

  test("says when something is not there, or when nobody runs the server yet", async () => {
    if (example.unknown) {
      const [input, answer] = example.unknown;
      const before = await contents();
      isLike(await operate(name, input), answer);
      expect(await contents()).toEqual(before);
    }
    await c.db.batch([{ sql: "UPDATE auth_user SET is_admin = 0" }]);
    const input = example.input(c);
    if (!example.early) expect(await operate(name, input)).toBe("conflict");
    else expect(typeof (await operate(name, input))).toBe("object");
  });
});
