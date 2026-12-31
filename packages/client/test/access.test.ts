import { expect, test } from "vitest";
import { connectAccess, readAccessSettings, roleFrom, type Share } from "../src/access.ts";
import type { Identity } from "../src/index.ts";

const settings = { url: "https://access.example.com/", id: "project_a", secret: "s" };
const MINUTE = 60_000;
const mia = (name = "Mia"): Identity => ({
  person: { id: "usr_1", name, email: "mia@example.com", confirmed: true },
  organizations: [],
  principals: ["person:usr_1", "member:org_1:usr_1", "organization:org_1"],
  signedOutAt: null,
});

/** Agent Access as `answer` has it, with a clock that is moved by hand. */
function start() {
  const world = {
    at: 0,
    asked: [] as string[],
    answer: async (): Promise<Response> => Response.json(mia()),
  };
  const access = connectAccess(settings, {
    now: () => world.at,
    fetch: (input) => {
      world.asked.push(String(input));
      return world.answer();
    },
  });
  return { world, access };
}
const gone = async () =>
  Response.json({ error: { code: "not_found", message: "" } }, { status: 404 });

test("asks once for everybody who wants to know at the same time, and again after a minute", async () => {
  const { world, access } = start();
  const all = await Promise.all([1, 2, 3].map(() => access.identity("usr_1")));
  expect(all.map((each) => each?.person.name)).toEqual(["Mia", "Mia", "Mia"]);
  expect(world.asked).toEqual(["https://access.example.com/v1/identity"]);
  world.answer = async () => Response.json(mia("Mia T."));
  world.at += MINUTE - 1;
  expect((await access.identity("usr_1"))?.person.name).toBe("Mia");
  world.at += 1;
  expect((await access.identity("usr_1"))?.person.name).toBe("Mia T.");
  world.answer = async () => Response.json(mia("Mia Three"));
  expect((await access.identity("usr_1", { fresh: true }))?.person.name).toBe("Mia Three");
});

test("tells a host that drops unfinished work to finish each question, also one that fails", async () => {
  const kept: Promise<unknown>[] = [];
  const answers = [Response.json(mia()), new Response("", { status: 500 })];
  const access = connectAccess(settings, {
    fetch: async () => answers.shift() ?? Response.error(),
    waitUntil: (promise) => void kept.push(promise),
  });
  await Promise.all([access.identity("usr_1"), access.identity("usr_1")]);
  expect(kept).toHaveLength(1);
  await expect(access.identity("usr_2")).rejects.toThrow("cannot be reached");
  expect(await Promise.all(kept)).toHaveLength(2);
});

test("a host that refuses to wait, and a fetch that answers at once, keep nobody from an answer", async () => {
  const access = connectAccess(settings, {
    fetch: (() => Response.json(mia())) as never,
    waitUntil: () => {
      throw new TypeError("Illegal invocation");
    },
  });
  expect((await access.identity("usr_1"))?.person.name).toBe("Mia");
});

test("an answer from before a fresh one does not replace it", async () => {
  const { world, access } = start();
  let finish = (_: Response) => {};
  world.answer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const slow = access.identity("usr_1");
  const finishSlow = finish;
  world.answer = gone;
  expect(await access.identity("usr_1", { fresh: true })).toBeNull();
  finishSlow(Response.json(mia()));
  await slow;
  expect(await access.identity("usr_1")).toBeNull();
});

test.each([
  ["no connection", async () => Promise.reject(new TypeError("fetch failed"))],
  ["an error page", async () => new Response("<h1>Bad gateway</h1>", { status: 502 })],
  ["a redirect", async () => new Response(null, { status: 302, headers: { location: "/" } })],
])("goes on for ten minutes with %s, then refuses", async (_, broken) => {
  const { world, access } = start();
  await access.identity("usr_1");
  world.answer = broken;
  world.at = 9 * MINUTE;
  for (let i = 0; i < 5; i++) expect(await access.identity("usr_1")).not.toBeNull();
  // Not asked every time, or each page would wait for the timeout.
  expect(world.asked).toHaveLength(2);
  world.at = 10 * MINUTE + 1;
  await expect(access.identity("usr_1")).rejects.toMatchObject({ code: "upstream", status: 502 });
  await expect(access.identity("usr_2")).rejects.toMatchObject({ code: "upstream" });
});

test("somebody who was removed is not kept for a moment longer", async () => {
  const { world, access } = start();
  await access.identity("usr_1");
  world.answer = gone;
  world.at = MINUTE;
  expect(await access.identity("usr_1")).toBeNull();
});

test("a wrong secret is not taken for somebody who left, nor for a server that is down", async () => {
  const { world, access } = start();
  await access.identity("usr_1");
  world.answer = async () =>
    Response.json({ error: { code: "unauthorized", message: "No." } }, { status: 401 });
  world.at = MINUTE;
  await expect(access.identity("usr_1")).rejects.toMatchObject({ code: "unauthorized" });
});

test("the strongest share decides, and everyone's only while the organization allows it", async () => {
  const { world, access } = start();
  let sharePublicly = true;
  world.answer = async () => Response.json({ shareOutside: true, sharePublicly });
  const item = (...shares: Parameters<typeof access.roleOf>[0]["shares"]) => ({
    organization: "org_1",
    shares,
  });
  const colleagues = { principal: "organization:org_1", role: "viewer" } as const;
  const me = { principal: "member:org_1:usr_1", role: "editor" } as const;
  const other = { principal: "member:org_1:usr_2", role: "owner" } as const;
  const everyone = { principal: "everyone", role: "viewer" } as const;
  expect(await access.roleOf(item(colleagues, me, other), mia())).toBe("editor");
  expect(await access.roleOf(item(other), mia())).toBeNull();
  expect(await access.roleOf(item(other, me), null)).toBeNull();
  expect(await access.roleOf(item(other, everyone), null)).toBe("viewer");
  sharePublicly = false;
  world.at += MINUTE;
  expect(await access.roleOf(item(other, everyone), null)).toBeNull();
  expect(await access.roleOf(item(colleagues, everyone), mia())).toBe("viewer");
});

test("the same is decided without waiting, from rules that were asked for before", () => {
  const shares: Share[] = [
    { principal: "everyone", role: "viewer" },
    { principal: "member:org_1:usr_1", role: "editor" },
    { principal: "member:org_1:usr_2", role: "owner" },
  ];
  expect(roleFrom(shares, mia(), { sharePublicly: false })).toBe("editor");
  expect(roleFrom(shares, null, { sharePublicly: true })).toBe("viewer");
  expect(roleFrom(shares, null, { sharePublicly: false })).toBeNull();
});

test("no settings means without Agent Access, and half of them is a mistake", () => {
  const env = {
    ...{ AGENT_ACCESS_URL: "https://a.example", AGENT_ACCESS_ID: "project_a" },
    AGENT_ACCESS_SECRET: "s",
  };
  expect(readAccessSettings({})).toBeNull();
  expect(readAccessSettings(env)).toEqual({
    url: "https://a.example",
    id: "project_a",
    secret: "s",
  });
  expect(() => readAccessSettings({ ...env, AGENT_ACCESS_SECRET: "" })).toThrow(
    "Set AGENT_ACCESS_SECRET too",
  );
});

test("a pass is asked for once a minute, and a refusal is not remembered", async () => {
  const { world, access } = start();
  const boards = "https://boards.example.com/mcp";
  world.answer = async () =>
    Response.json({ error: { code: "forbidden", message: "" } }, { status: 403 });
  expect(await access.pass("usr_1", boards)).toBeNull();
  world.answer = async () => Response.json({ token: "pass_1", expiresAt: "" });
  for (let i = 0; i < 3; i++)
    expect(await access.pass("usr_1", boards)).toMatchObject({ token: "pass_1" });
  expect(world.asked).toHaveLength(2);
  await access.pass("usr_2", boards);
  world.at = MINUTE;
  await access.pass("usr_1", boards);
  expect(world.asked).toHaveLength(4);
});

test("no text in a person or an address leads to the pass of another", async () => {
  const asked: unknown[] = [];
  const access = connectAccess(settings, {
    fetch: async (_, init) => {
      asked.push(JSON.parse(String(init?.body)));
      return Response.json({ token: `pass_${asked.length}`, expiresAt: "" });
    },
  });
  const pairs = [
    ["usr_1\nx", "y"],
    ["usr_1", "x\ny"],
    ['usr_1","x', "y"],
    ["usr_1", 'x","y'],
  ] as const;
  const passes = await Promise.all(
    pairs.map(([person, resource]) => access.pass(person, resource)),
  );
  expect(passes.map((pass) => pass?.token)).toEqual(["pass_1", "pass_2", "pass_3", "pass_4"]);
  expect(asked).toEqual(pairs.map(([person, resource]) => ({ person, resource })));
});

test("fetch gives the status text of the answer, or an empty one", async () => {
  const { world, access } = start();
  world.answer = async () => new Response("later", { status: 503, statusText: "Back at noon" });
  const told = await access.fetch("/v1/anything", {});
  expect([told.status, told.statusText, await told.text()]).toEqual([503, "Back at noon", "later"]);
  world.answer = async () => new Response(null, { status: 204, statusText: "Nothing here" });
  expect((await access.fetch("/v1/anything", {})).statusText).toBe("Nothing here");
  world.answer = async () => new Response("fine");
  expect((await access.fetch("/v1/anything", {})).statusText).toBe("");
});
