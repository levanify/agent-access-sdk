/**
 * Everything that opens something: how long it works, how often, and what ends it. One row for each,
 * tried against every end there is. Nothing is used twice, and nothing works after its end.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { allowPage, type Cast, cast } from "./cast.ts";
import {
  AGENT_CALLBACK,
  agentTokens,
  askConsent,
  Browser,
  challengeFor,
  location,
  type Project,
  registerAgent,
  shown,
  VERIFIER,
} from "./support.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let c: Cast;
beforeAll(async () => {
  c = await cast();
});
/** Ours go by the clock of the server, those of better-auth by the real one. */
const setClock = (time: number) => {
  c.world.ports.clock = new Date(time);
  vi.setSystemTime(time);
};
const wait = (ms: number) => setClock(Date.now() + ms);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setClock(c.world.ports.clock.getTime() + 5_000);
});
afterEach(async () => {
  await c.reset();
  vi.useRealTimers();
});

const ENDS = {
  "she left the organization": () =>
    c.ada.submit(`/organizations/${c.acme}/people`, "remove", { person: c.ids.mia }),
  "she was removed from the server": () =>
    c.olive.submit("/server/people", "remove", { person: c.ids.mia }),
  "she removed her agents": async () => {
    for (const id of await c.connections()) await c.mia.submit("/agents", "remove", { id });
  },
  "she signed out everywhere": () => c.mia.submit("/account", "sign-out"),
  "she changed her password": () =>
    c.mia.submit("/account", "password", {
      ...{ current: "a long password", password: "another password" },
    }),
  "the product was disconnected": () =>
    c.olive.submit("/server/projects", "disconnect", { project: c.projects.boards.id }),
  "the product was ended in Kit": () =>
    c.world.permit(c.projects.boards, `organization:${c.acme}`, []),
  "invitations were withdrawn": async () => {
    const path = `/organizations/${c.acme}/people`;
    const waiting = (await c.ada.page(path)).matchAll(/name="id" value="(inv_\w+)"/g);
    for (const [, id = ""] of waiting) await c.ada.submit(path, "withdraw", { id });
  },
  "the operator made another link": () =>
    c.olive.submit("/server/people", "link", { person: c.ids.mia }),
};
type End = keyof typeof ENDS;

const agentWorks = async (project: Project, token: string | undefined) =>
  (await c.world.ask(project, "agent", { token: token ?? "none" })).ok;
/** The code that an agent gets after somebody allowed it. */
async function agentCode() {
  const client = await registerAgent(c.world);
  const { resource } = c.projects.boards;
  const { request } = await askConsent(c.mia, client, { resource });
  const answer = await c.mia.post("/oauth2/consent", {
    ...{ request, scope: ["read", "offline_access"], organization: c.acme, answer: "allow" },
  });
  const code = new URL(location(answer)).searchParams.get("code") ?? "";
  const form = { grant_type: "authorization_code", code, redirect_uri: AGENT_CALLBACK, resource };
  return { client, form: { ...form, code_verifier: VERIFIER } };
}
/** What an agent does when its token is over. The same refresh token each time. */
async function refreshing() {
  const { client, form } = await agentCode();
  const { refresh_token = "" } = await agentTokens(c.world, client, form);
  return () => agentTokens(c.world, client, { grant_type: "refresh_token", refresh_token });
}
/** The code that a product gets when somebody signs in to it. */
async function signInCode() {
  const { boards } = c.projects;
  const query = new URLSearchParams({
    ...{ client_id: boards.id, redirect_uri: boards.callback, response_type: "code" },
    ...{ scope: "openid email", state: "s", nonce: "n", code_challenge_method: "S256" },
    code_challenge: await challengeFor(VERIFIER),
  });
  const back = new URL(location(await c.mia.send(`/oauth2/authorize?${query}`)));
  const code = back.searchParams.get("code") ?? "";
  return { code, redirect_uri: boards.callback, code_verifier: VERIFIER };
}
const exchange = async (form: Record<string, string>, project = c.projects.boards) => {
  const response = await c.world.fetch("/oauth2/token", {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${project.id}:${project.secret}`)}` },
    body: new URLSearchParams({ grant_type: "authorization_code", ...form }),
  });
  return response.ok && "id_token" in ((await response.json()) as object);
};

interface Kind {
  /** Makes one, and gives what uses it and says whether that worked. */
  make(): Promise<() => Promise<boolean>>;
  /** Three uses at the same moment, where using it moves the clock: what works of all that they gave. */
  together?: () => Promise<boolean[]>;
  /** Null when it works until somebody ends it. */
  lasts: number | null;
  once?: true;
  /** All the others do not. */
  endedBy: End[];
}
const LOST: End[] = [
  "she left the organization",
  "she was removed from the server",
  "she removed her agents",
  "the product was disconnected",
];
const KINDS: Record<string, Kind> = {
  "a session": {
    async make() {
      c.mia.cookies.clear();
      await c.mia.post("/signin", { email: "mia@example.com", password: "a long password" });
      const own = new Browser(c.world);
      for (const [name, value] of c.mia.cookies) own.cookies.set(name, value);
      return async () => (await own.send("/account")).status === 200;
    },
    lasts: 30 * DAY,
    endedBy: [
      ...(["she was removed from the server", "she signed out everywhere"] as const),
      "she changed her password",
    ],
  },
  "a link to choose a password": {
    async make() {
      const page = await c.olive.submit("/server/people", "link", { person: c.ids.mia });
      const link = shown(page);
      return async () =>
        (await new Browser(c.world).post(link, { password: "chosen again" })).status === 303;
    },
    ...{ lasts: 7 * DAY, once: true },
    endedBy: [
      ...(["she was removed from the server", "she signed out everywhere"] as const),
      ...(["she changed her password", "the operator made another link"] as const),
    ],
  },
  "an invitation": {
    async make() {
      const page = await c.ada.submit(`/organizations/${c.acme}/people`, "invite", {
        email: "kim@example.com",
      });
      const link = shown(page);
      return async () => {
        const answer = { name: "Kim", password: "a long password" };
        return (await new Browser(c.world).post(link, answer)).status === 303;
      };
    },
    ...{ lasts: 14 * DAY, once: true, endedBy: ["invitations were withdrawn"] },
  },
  "the code of a sign-in": {
    async make() {
      const form = await signInCode();
      return () => exchange(form);
    },
    ...{ lasts: 10 * MINUTE, once: true },
    endedBy: [
      ...(["she was removed from the server", "she signed out everywhere"] as const),
      ...(["she changed her password", "the product was disconnected"] as const),
    ],
  },
  "the code of an agent": {
    async make() {
      const { client, form } = await agentCode();
      return async () => {
        const { access_token } = await agentTokens(c.world, client, form);
        return agentWorks(c.projects.boards, access_token);
      };
    },
    ...{ lasts: 10 * MINUTE, once: true },
    // It belongs to the browser that asked, until the agent has its tokens.
    endedBy: [...LOST, "she signed out everywhere", "she changed her password"],
  },
  "the token of an agent": {
    async make() {
      const { client, form } = await agentCode();
      const { access_token } = await agentTokens(c.world, client, form);
      return () => agentWorks(c.projects.boards, access_token);
    },
    ...{ lasts: HOUR, endedBy: LOST },
  },
  "the refresh token of an agent": {
    async make() {
      const refresh = await refreshing();
      return async () => {
        const next = await refresh();
        // An answer that was lost can be fetched again for half a minute.
        wait(MINUTE);
        return agentWorks(c.projects.boards, next.access_token);
      };
    },
    async together() {
      const refresh = await refreshing();
      const answers = await Promise.all([refresh(), refresh(), refresh()]);
      // Not before all have their answer: to one that is still on its way, a minute would make this a
      // token that comes back late, and that ends everything.
      wait(MINUTE);
      const given = new Set(answers.map(({ access_token }) => access_token));
      return Promise.all([...given].map((token) => agentWorks(c.projects.boards, token)));
    },
    ...{ lasts: 30 * DAY, once: true, endedBy: LOST },
  },
  "a key": {
    make: async () => () => agentWorks(c.projects.boards, c.key),
    ...{ lasts: null, endedBy: LOST },
  },
  "the pass of a project": {
    async make() {
      const { harness, boards } = c.projects;
      const asked = { person: c.ids.mia, resource: boards.resource };
      const { token } = await c.world.call(harness, "pass", asked);
      return () => agentWorks(boards, token);
    },
    ...{ lasts: 10 * MINUTE, endedBy: LOST },
  },
  "the pass of Kit": {
    async make() {
      const { kit, boards } = c.projects;
      const token = c.inKit.access_token;
      const [product] = await c.world.call(kit, "products", { token, handle: "boards" });
      return () => agentWorks(boards, product?.pass.token);
    },
    ...{ lasts: MINUTE, endedBy: [...LOST, "the product was ended in Kit"] },
  },
};

describe.each(Object.entries(KINDS))("%s", (_, { make, together, lasts, once, endedBy }) => {
  test("works until its time is over", async () => {
    const works = await make();
    wait(lasts === null ? 3650 * DAY : lasts - 2_000);
    expect(await works()).toBe(true);
    if (lasts === null) return;
    await c.reset();
    setClock(c.world.ports.clock.getTime() + 5_000);
    const worksNot = await make();
    wait(lasts + 1_000);
    expect(await worksNot()).toBe(false);
  });

  test("works as often as it should, also at the same moment", async () => {
    const works = await make();
    expect([await works(), await works()]).toEqual([true, !once]);
    if (!once) return;
    await c.reset();
    setClock(c.world.ports.clock.getTime() + 5_000);
    const race = together ? null : await make();
    const all = race ? await Promise.all([race(), race(), race()]) : await together?.();
    expect(all?.filter(Boolean)).toHaveLength(1);
  });

  test.each(Object.keys(ENDS) as End[])("after %s", async (end) => {
    const works = await make();
    await ENDS[end]();
    expect(await works()).toBe(!endedBy.includes(end));
  });
});

describe("a code that somebody else got hold of", () => {
  test.each([
    ["with another verifier", { code_verifier: "w".repeat(64) }],
    ["for another address", { redirect_uri: "https://boards.example.com/other" }],
  ])("is worth nothing %s", async (_, change) => {
    expect(await exchange({ ...(await signInCode()), ...change })).toBe(false);
    const { client, form } = await agentCode();
    expect(await agentTokens(c.world, client, { ...form, ...change })).toHaveProperty("error");
  });

  test("is worth nothing to another project or app", async () => {
    const { sites } = c.projects;
    expect(await exchange({ ...(await signInCode()), redirect_uri: sites.callback }, sites)).toBe(
      false,
    );
    const { form } = await agentCode();
    const other = await registerAgent(c.world);
    expect(await agentTokens(c.world, other, form)).toHaveProperty("error");
  });

  test("ends what was given for it, when it comes a second time", async () => {
    const { boards } = c.projects;
    const { client, form } = await agentCode();
    const first = await agentTokens(c.world, client, form);
    expect(await agentWorks(boards, first.access_token)).toBe(true);
    expect(await agentTokens(c.world, client, form)).toHaveProperty("error");
    expect(await agentWorks(boards, first.access_token)).toBe(false);
  });

  test("a refresh token that comes back late ends all that came from it", async () => {
    const { boards } = c.projects;
    const { client, form } = await agentCode();
    const { refresh_token = "" } = await agentTokens(c.world, client, form);
    const refresh = (token = "") =>
      agentTokens(c.world, client, { grant_type: "refresh_token", refresh_token: token });
    const next = await refresh(refresh_token);
    wait(MINUTE);
    expect(await refresh(refresh_token)).toHaveProperty("error");
    expect(await refresh(next.refresh_token)).toHaveProperty("error");
    expect(await agentWorks(boards, next.access_token)).toBe(false);
  });
});

test("another answer of the same person ends the tokens for the one before", async () => {
  const { harness, boards } = c.projects;
  const asked = { person: c.ids.mia, resource: boards.resource };
  const { token } = await c.world.call(harness, "pass", asked);
  const form = { do: "allow", organization: c.acme };
  await c.mia.post(allowPage(harness, boards), { ...form, scope: ["read", "write"] });
  expect(await agentWorks(boards, token)).toBe(true);
  await c.mia.post(allowPage(harness, boards), { ...form, scope: ["read"] });
  expect(await agentWorks(boards, token)).toBe(false);
});
