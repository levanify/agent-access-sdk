/** Products in Kit: who may use them, and what agents did there. The rest is in conformance.ts. */
import {
  type ActionRecord,
  connectAccess,
  createRecorder,
  type Principal,
  type RecordedAction,
} from "@agent-access/client";
import { beforeEach, describe, expect, test } from "vitest";
import { allowPage, stored } from "./cast.ts";
import {
  AGENT_CALLBACK,
  askConsent,
  type Browser,
  connectAgent,
  idOf,
  interruptible,
  join,
  organization,
  type Project,
  registerAgent,
  shown,
  World,
} from "./support.ts";

let world: World;
let olive: Browser;
let mia: Browser;
let miaId: string;
let acme: string;
let boards: Project;
let kit: Project;
let interrupt: ReturnType<typeof interruptible>;

beforeEach(async () => {
  interrupt = interruptible();
  world = await World.start({}, interrupt.db);
  olive = await world.operator();
  acme = await organization(olive);
  [boards, kit] = [await world.project(), await world.gateway()];
  mia = await join(olive, acme, { name: "Mia", email: "mia@example.com" });
  miaId = await idOf(mia, boards);
});

const permits = async () =>
  ((await world.operate("server", {})) as { permits: { principal: Principal }[] }).permits.map(
    ({ principal }) => principal,
  );

describe("what agents did", () => {
  const action = (more: Partial<ActionRecord> = {}): ActionRecord => ({
    ...{ id: crypto.randomUUID(), at: new Date().toISOString(), trace: null },
    ...{ organization: acme, person: miaId, connection: "con_1", action: "edit_board" },
    ...{ outcome: "ok", item: "board_1", ms: 12, ...more },
  });
  const listed = async () => {
    // They are given out once nothing older can come any more.
    world.ports.clock = new Date(world.ports.clock.getTime() + 60_000);
    const answer = await world.operate("actions", { organization: acme });
    return (answer as { actions: RecordedAction[] }).actions;
  };

  test("one record that is refused does not take the others with it", async () => {
    const good = [action(), action()];
    const bad = action({ action: "Edited the plan" });
    const [first, second] = good as [ActionRecord, ActionRecord];
    await expect(world.call(boards, "record", { actions: [first, bad, second] })).rejects.toThrow(
      "invalid",
    );
    expect((await listed()).map(({ id }) => id).sort()).toEqual(good.map(({ id }) => id).sort());
  });

  test("an id that not every database can keep is refused, or it would be sent for ever", async () => {
    // Postgres fails on it, and the product takes that for a server that is away.
    await expect(
      world.call(boards, "record", { actions: [action({ item: "board\u0000" })] }),
    ).rejects.toThrow("invalid");
  });

  test("a hundred records with the longest names arrive, whatever the server takes at once", async () => {
    const { appOrigin: url } = world.config;
    const access = connectAccess(
      { url, id: boards.id, secret: boards.secret },
      { fetch: (to, init) => world.fetch(String(to).slice(url.length), init) },
    );
    const recorder = createRecorder(access);
    const by = await world.call(boards, "agent", {
      token: (await connectAgent(mia, boards, acme)).access_token,
    });
    for (let at = 0; at < 100; at++)
      recorder.record(by, { action: "a".repeat(128), outcome: "ok", item: "\u754c".repeat(200) });
    await recorder.recorded();
    expect(await listed()).toHaveLength(100);
  });

  test("what a newer product adds to a record is left out, and the rest is kept", async () => {
    const newer = { ...action(), title: "The plan for March" };
    await world.call(boards, "record", { actions: [newer] });
    expect((await listed()).map(({ id }) => id)).toEqual([newer.id]);
    expect(JSON.stringify(await stored(world.ports.db))).not.toContain("March");
  });

  test("whatever trace a product accepts is accepted here", async () => {
    // `traceOf` in the client takes it, and an agent can send any.
    const trace = "00000000-1111-0000-0000-000000000001";
    await world.call(boards, "record", { actions: [action({ trace })] });
    expect((await listed()).map((one) => one.trace)).toEqual([trace]);
  });

  test("of a product that nobody knows any more, only that something was done is kept", async () => {
    // It could be somebody's memory, which was disconnected or got another handle meanwhile.
    const trace = crypto.randomUUID();
    const one = action({ product: "memory", action: "forget_doctor", item: "note_9", trace });
    await world.call(kit, "record", { actions: [one] });
    expect(await listed()).toMatchObject([{ action: "private", item: null, outcome: "ok" }]);
  });

  describe("in a product that becomes personal", () => {
    let memory: Project;
    const becomesPersonal = () => {
      const { id, origin: url, callback, resource } = memory;
      const scopes = ["read", "write"];
      const input = { id, name: "Memory", url, callback, resource, scopes, kind: "personal" };
      return world.operate("update", input);
    };
    const forget = (more: Partial<ActionRecord> = {}) =>
      action({ action: "forget_doctor", item: "note_9", ...more });
    beforeEach(async () => {
      memory = await world.project("Memory");
    });

    test("nobody can read any more what they did before, whoever reported it", async () => {
      await world.call(memory, "record", { actions: [forget()] });
      await world.call(kit, "record", { actions: [forget({ product: "memory" })] });
      await world.call(boards, "record", { actions: [action()] });
      expect(JSON.stringify(await listed())).toContain("forget_doctor");
      await becomesPersonal();
      const now = await listed();
      expect(now.map(({ product, action, item }) => [product, action, item]).sort()).toEqual([
        ["Boards", "edit_board", "board_1"],
        ["Memory", "private", null],
        ["Memory", "private", null],
      ]);
      const kept = JSON.stringify(await stored(world.ports.db));
      expect([kept.includes("forget_doctor"), kept.includes("note_9")]).toEqual([false, false]);
    });

    test("what is reported at that moment is private too", async () => {
      interrupt.before("INSERT INTO agent_actions", becomesPersonal);
      await world.call(memory, "record", { actions: [forget()] });
      expect(interrupt.happened()).toBe(true);
      expect(await listed()).toMatchObject([{ product: "Memory", action: "private", item: null }]);
    });
  });
});

describe("a permit", () => {
  test("ends with the person it was for", async () => {
    await world.permit(boards, `member:${acme}:${miaId}`);
    await olive.submit("/server/people", "remove", { person: miaId });
    expect(await permits()).toEqual([]);
  });

  test("is not given to somebody who leaves at the same moment", async () => {
    const mine = `member:${acme}:${miaId}` as const;
    interrupt.before("INSERT INTO product_permits", () =>
      olive.submit(`/organizations/${acme}/people`, "remove", { person: miaId }),
    );
    await expect(world.permit(boards, mine)).rejects.toThrow("Reload");
    expect(interrupt.happened()).toBe(true);
    expect(await permits()).toEqual([]);

    // Otherwise it would be waiting for them when they are invited again.
    const page = await olive.submit(`/organizations/${acme}/people`, "invite", {
      email: "mia@example.com",
    });
    await mia.post(shown(page));
    await expect(connectAgent(mia, kit, acme, undefined, undefined, [boards.id])).rejects.toThrow();
  });

  test("is not given to a group that is removed at the same moment", async () => {
    const path = `/organizations/${acme}/groups`;
    const page = await olive.submit(path, "create", { name: "Design" });
    const group = /name="group" value="(grp_\w+)"/.exec(page)?.[1] ?? "";
    interrupt.before("INSERT INTO product_permits", () => olive.submit(path, "delete", { group }));
    await expect(world.permit(boards, `group:${group}`)).rejects.toThrow("Reload");
    expect(interrupt.happened()).toBe(true);
    expect(await permits()).toEqual([]);
  });
});

describe("the answer on the consent page", () => {
  const connections = async () =>
    (await world.ports.db.batch([{ sql: "SELECT scopes FROM connections" }]))[0]?.rows;
  const allow = { answer: "allow", scope: ["read", "write"] };

  test("counts only for the request that this server signed", async () => {
    const client = await registerAgent(world);
    const asked = { resource: boards.resource, scope: "read" };
    const { request } = await askConsent(mia, client, asked);
    for (const [from, to] of [
      ["scope=read", "scope=read+write"],
      [encodeURIComponent(AGENT_CALLBACK), encodeURIComponent("https://evil.example/")],
      ["sig=", "sig=x"],
    ] as const) {
      expect(request).toContain(from);
      const changed = { ...allow, organization: acme, request: request.replace(from, to) };
      expect((await mia.post("/oauth2/consent", changed)).status, to).toBe(400);
    }
    expect(await connections()).toEqual([]);
  });

  test("gives no more than what the app asked for", async () => {
    const client = await registerAgent(world);
    const asked = { resource: boards.resource, scope: "read" };
    const { request } = await askConsent(mia, client, asked);
    await mia.post("/oauth2/consent", { ...allow, organization: acme, request });
    expect(await connections()).toEqual([{ scopes: '["read"]' }]);
  });

  test("chooses only products that the person may use, also when they may later", async () => {
    const sites = await world.project("Sites");
    await world.permit(boards, `organization:${acme}`);
    const chosen = [boards.id, sites.id];
    const { access_token: token } = await connectAgent(mia, kit, acme, ["read"], undefined, chosen);
    await world.permit(sites, `organization:${acme}`);
    const products = await world.call(kit, "products", { token });
    expect(products.map(({ handle }) => handle)).toEqual(["boards"]);
  });
});

/** The client asks these again when an answer got lost, so asking twice must do no harm. */
describe("what an agent brings", () => {
  const who = (at: Project, token: string) => world.call(at, "agent", { token });

  test("is a pass for one product, also where its person may use more", async () => {
    const sites = await world.project("Sites");
    for (const each of [boards, sites]) await world.permit(each, `member:${acme}:${miaId}`);
    const { access_token: token } = await connectAgent(mia, kit, acme, ["read"], undefined, ["*"]);
    const products = await world.call(kit, "products", { token });
    expect(products.map(({ handle }) => handle).sort()).toEqual(["boards", "sites"]);
    for (const { handle, pass } of products) {
      const [right, wrong] = handle === "boards" ? [boards, sites] : [sites, boards];
      expect((await who(right, pass.token)).person.id).toBe(miaId);
      await expect(who(wrong, pass.token)).rejects.toThrow("not_found");
    }
  });

  test("counts for the project it is connected to, when one app is connected to two", async () => {
    const sites = await world.project("Sites");
    const other = await organization(olive, "Second");
    const one = await connectAgent(olive, boards, acme, ["read", "write"]);
    const two = await connectAgent(olive, sites, other, ["read"], one.client);
    const at = {
      boards: await who(boards, one.access_token),
      sites: await who(sites, two.access_token),
    };
    expect(at.boards).toMatchObject({ organization: acme, scopes: ["read", "write"] });
    expect(at.sites).toMatchObject({ organization: other, scopes: ["read"] });
    expect(at.boards.agent.id).not.toBe(at.sites.agent.id);
    await expect(who(sites, one.access_token)).rejects.toThrow("not_found");
  });

  test("is refused when it is bound to a key that nobody asked it to prove", async () => {
    const { access_token: token } = await connectAgent(mia, boards, acme, ["read"]);
    expect((await who(boards, token)).person.id).toBe(miaId);
    await world.ports.db.batch([
      { sql: 'UPDATE auth_oauth_access_token SET confirmation = \'{"jkt":"x"}\'' },
    ]);
    await expect(who(boards, token)).rejects.toThrow("not_found");
  });
});

test("what the client may ask twice changes nothing that lasts", async () => {
  await world.permit(boards, `organization:${acme}`);
  const harness = await world.project("Harness");
  const { access_token: token } = await connectAgent(mia, boards, acme);
  const { access_token: kitToken } = await connectAgent(mia, kit, acme, undefined, undefined, [
    "*",
  ]);
  const allow = { do: "allow", organization: acme, scope: ["read"] };
  await mia.post(allowPage(harness, boards), allow);
  const identity = { person: miaId };
  const pass = { ...identity, resource: boards.resource };
  const ask = async () => {
    const answers = [
      await world.call(boards, "identity", identity),
      await world.call(boards, "agent", { token }),
      await world.call(boards, "search", { ...identity, organization: acme, text: "" }),
      await world.call(boards, "describe", { principals: [`person:${miaId}`] }),
      await world.call(boards, "members", { principals: [`organization:${acme}`] }),
      await world.call(boards, "rules", { organization: acme }),
      await world.call(harness, "reachable", identity),
    ];
    const made = await world.call(harness, "pass", pass);
    const [product] = await world.call(kit, "products", { token: kitToken });
    await Promise.all(world.deferred.splice(0));
    return { answers, passes: [made.token, product?.pass.token ?? ""] };
  };
  const first = await ask();
  const passes = ["auth_oauth_access_token", "kit_passes"];
  const before = await stored(world.ports.db, passes);
  const again = await ask();
  expect(again.answers).toEqual(first.answers);
  expect(await stored(world.ports.db, passes)).toEqual(before);
  // Each asking makes a pass of its own, and an earlier one goes on until it ends.
  for (const pass of [...first.passes, ...again.passes])
    expect((await world.call(boards, "agent", { token: pass })).person.id).toBe(miaId);
});
