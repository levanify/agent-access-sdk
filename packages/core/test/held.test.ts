/**
 * Every page and every answer, word for word, as they were before the server was written with Effect.
 * `vitest -u` writes them anew. Do that only for a change that somebody asked for.
 */
import type { Operation, OperatorOperation } from "@agent-access/client";
import { beforeAll, describe, test } from "vitest";
import { packKey } from "../src/payments.ts";
import { allowPage, type Cast, cast, PACK } from "./cast.ts";
import { OWNER_KEY } from "./support.ts";
import { basic, EVIL, HOSTILE, held, START, same, ticking, transcript } from "./transcript.ts";

const holdLog = held("log");

describe("a server where everybody and everything is there once", () => {
  let c: Cast;
  beforeAll(async () => {
    c = await cast(ticking);
  });

  test("the pages, for everybody", async () => {
    const pages = transcript();
    const inside = ["", "/people", "/groups", "/usage", "/products", "/actions", "/settings"];
    const paths = [
      ...["/", "/agents", "/account", allowPage(c.projects.harness, c.projects.boards)],
      ...[allowPage(c.projects.harness, c.projects.kit), "/agents/allow", "/nothing"],
      ...["/server/organizations", "/server/people", "/server/projects"],
      ...[...inside, "/activity", "/nothing"].map((place) => `/organizations/${c.acme}${place}`),
      ...[`/organizations/${c.elsewhere}`, "/organizations/org_x/people"],
      ...[`/organizations/${c.acme}/actions?show=trouble`, "/?done=saved", "/?done=toString"],
    ];
    for (const who of ["stranger", "olive", "ada", "mia", "eve"] as const)
      for (const path of paths)
        await pages.answer(`${who} ${pages.plain(path)}`, await c[who].send(path));
    for (const method of ["HEAD", "PUT", "DELETE", "OPTIONS"])
      await pages.answer(`${method} /agents`, await c.mia.send("/agents", { method }));
    await same("pages", pages.text());
  });

  test("the forms that show something once, or say why not", async () => {
    const forms = transcript();
    const send = async (
      who: "olive" | "ada" | "mia",
      path: string,
      form: Record<string, string | string[]>,
    ) => {
      const name = `${who} ${path} ${JSON.stringify(form)}`;
      await forms.answer(forms.plain(name), await c[who].post(path, form));
    };
    const acme = `/organizations/${c.acme}`;
    const { boards, harness, kit } = c.projects;
    await send("ada", `${acme}/people`, { do: "invite", email: "kim@example.com", role: "admin" });
    await send("ada", `${acme}/people`, { do: "invite", email: "kim@example.com" });
    await send("ada", `${acme}/people`, { do: "invite", email: "mia@example.com" });
    await send("ada", `${acme}/people`, { do: "invite", email: "nobody" });
    await send("mia", `${acme}/people`, { do: "invite", email: "kim@example.com" });
    await send("ada", `${acme}/people`, { do: "remove", person: "usr_x" });
    await send("ada", `${acme}/people`, { do: "withdraw", id: "inv_x" });
    await send("ada", `${acme}/people`, { do: "nothing" });
    await send("ada", `${acme}/people`, {});
    await send("ada", `${acme}/groups`, { do: "create", name: " " });
    await send("ada", `${acme}/groups`, { do: "create", name: "design" });
    await send("ada", `${acme}/groups`, { do: "create", name: HOSTILE });
    await send("ada", `${acme}/groups`, { do: "put-in", group: c.group, person: c.ids.mia });
    await send("ada", `${acme}/groups`, { do: "delete", group: "grp_x" });
    await send("ada", `${acme}/settings`, { do: "rename", name: HOSTILE });
    await send("ada", `${acme}/settings`, { do: "limit", limit: "-1" });
    await send("ada", `${acme}/settings`, { do: "limit", limit: "1,000.5" });
    await send("ada", `${acme}/usage`, { do: "buy", pack: "1-1-usd" });
    await send("ada", `${acme}/usage`, { do: "buy", pack: packKey(PACK) });
    await send("mia", `${acme}/overview`, { do: "leave" });
    await c.ada.submit(`${acme}/people`, "role", { person: c.ids.olive, role: "member" });
    await send("ada", `${acme}/overview`, { do: "leave" });
    await send("olive", `${acme}/products`, { do: "permit", project: boards.id, principal: "x" });
    const everybody = `organization:${c.acme}`;
    await send("olive", `${acme}/products`, {
      ...{ do: "permit", project: boards.id, principal: everybody, scope: ["write"] },
    });
    await send("olive", `${acme}/products`, {
      ...{ do: "permit", project: kit.id, principal: everybody, scope: ["read"] },
    });
    await send("olive", "/", { do: "create", name: "" });
    await send("mia", "/", { do: "create", name: "Mine" });
    await send("mia", "/agents", { do: "remove", id: "con_x" });
    await send("ada", "/agents", { do: "key", name: "", project: boards.id, scope: "read" });
    await send("ada", "/agents", { do: "key", name: "Key", project: kit.id, scope: "read" });
    await send("ada", "/agents", { do: "key", name: "Key", project: "x", scope: "read" });
    await send("ada", "/agents", { do: "key", name: HOSTILE, project: boards.id, scope: "read" });
    await send("ada", "/agents", { do: "key", name: "Key", project: boards.id });
    await send("ada", allowPage(harness, boards), { do: "allow" });
    await send("ada", allowPage(harness, boards), { do: "allow", scope: ["read"] });
    await send("olive", "/server/organizations", { do: "credits", organization: c.acme });
    await send("olive", "/server/organizations", {
      ...{ do: "credits", organization: c.acme, credits: "2.5", note: HOSTILE, reference: "gift" },
    });
    await send("olive", "/server/organizations", {
      ...{ do: "credits", organization: c.acme, credits: "2.5", note: HOSTILE, reference: "two" },
    });
    await send("olive", "/server/people", { do: "link", person: c.ids.noa });
    await send("olive", "/server/people", { do: "link", person: "usr_x" });
    await send("olive", "/server/people", { do: "remove", person: c.ids.olive });
    await send("olive", "/server/projects", { do: "standard", project: boards.id });
    await send("olive", "/server/projects", { do: "standard", project: boards.id, scope: "read" });
    await send("ada", "/server/people", { do: "remove", person: c.ids.noa });
    await send("ada", "/account", { do: "password", current: "wrong", password: "long enough 1" });
    await send("ada", "/account", { do: "password", current: "a long password", password: "x" });
    for (const path of ["", "/people", "/groups", "/settings", "/usage", "/activity"])
      await forms.answer(`olive then ${path}`, await c.olive.send(acme + path));
    await forms.answer("ada then /agents", await c.ada.send("/agents"));
    await forms.answer("olive then /server/projects", await c.olive.send("/server/projects"));
    await send("ada", "/account", {
      ...{ do: "password", current: "a long password", password: "another password" },
    });
    await forms.answer("no origin", await c.olive.post("/", { do: "create", name: "Evil" }, null));
    await forms.answer("evil origin", await c.olive.post("/", { do: "create" }, EVIL));
    const large = "x".repeat(65 * 1024);
    await forms.answer("too large", await c.olive.post("/", { do: "create", name: large }));
    await c.reset();
    await same("forms", forms.text());
  });

  test("what the two APIs say to a wrong question", async () => {
    const answers = transcript();
    const { boards, harness, kit } = c.projects;
    const org = c.acme;
    const person = c.ids.mia;
    const work = { organization: org, person, reference: "turn-9", what: "Work" };
    const action = {
      ...{ id: "0f8fad5b-d9cb-469f-a165-70867728950e", at: "2026-01-01T00:00:00.000Z" },
      ...{ trace: "0f8fad5b-d9cb-469f-a165-70867728950f", organization: org, person },
      ...{ connection: "con_1", action: "edit_board", item: "board_1", ms: 12, outcome: "ok" },
    };
    const mine = { url: "https://notes.example.com", callback: "https://notes.example.com/cb" };
    const project = {
      ...{ name: "Notes", ...mine, resource: "https://notes.example.com/mcp", scopes: ["read"] },
      ...{ kind: "work", handle: "notes" },
    };
    const forProjects: { [Name in Operation]: [typeof boards, object] } = {
      identity: [boards, { person }],
      agent: [boards, { token: c.agent.access_token }],
      search: [boards, { person, organization: org, text: "noa" }],
      describe: [boards, { principals: ["everyone", `person:${person}`] }],
      members: [boards, { principals: [`organization:${org}`], offset: 0 }],
      rules: [boards, { organization: org }],
      invite: [
        boards,
        {
          ...{ person, organization: org, email: "g@example.com", about: "Plan" },
          returnTo: `${boards.origin}/b/1`,
        },
      ],
      reachable: [harness, { person }],
      products: [kit, { token: c.inKit.access_token, handle: "boards" }],
      record: [boards, { actions: [action] }],
      pass: [harness, { person, resource: boards.resource }],
      reserve: [boards, { ...work, credits: 5, minutes: 30 }],
      settle: [boards, { id: c.reservation.id, credits: 2 }],
    };
    const forOperator: { [Name in OperatorOperation]: object } = {
      server: {},
      begin: { name: "Olive", email: "olive@example.com" },
      organization: { name: "New" },
      invite: { organization: org, email: "g@example.com", role: "member" },
      connect: project,
      update: { ...project, id: boards.id },
      secret: { id: boards.id },
      disconnect: { id: boards.id },
      permit: { project: boards.id, principal: `organization:${org}`, scopes: ["read"] },
      standard: { project: boards.id, scopes: ["read"], existing: true },
      actions: { organization: org, after: "" },
    };
    type Send = (body: string) => Promise<Response>;
    const answerOf = async (send: Send, body: unknown) => {
      const response = await send(typeof body === "string" ? body : JSON.stringify(body));
      const text = answers.plain(await response.text());
      if (response.ok) await c.reset();
      return `${response.status} ${text}`;
    };
    const ask = async (name: string, send: Send, good: object) => {
      answers.add(`\n### ${name}`, await answerOf(send, good));
      for (const body of ["", "{", "[]", "null", '"text"', "5", "{}"])
        answers.add(`${JSON.stringify(body)}: ${await answerOf(send, body)}`);
      answers.add(`more: ${await answerOf(send, { ...good, more: 1 })}`);
      for (const [path, body] of changes(good))
        answers.add(`${path}: ${await answerOf(send, body)}`);
    };
    for (const [name, [from, good]] of Object.entries(forProjects))
      await ask(name, (body) => sendAs(c, `/v1/${name}`, basic(from), body), good);
    for (const [name, good] of Object.entries(forOperator))
      await ask(
        `operator ${name}`,
        (body) => sendAs(c, `/v1/operator/${name}`, `Bearer ${OWNER_KEY}`, body),
        good,
      );
    const large = `{"person":"${"x".repeat(65 * 1024)}"}`;
    for (const [name, path, key, body, method] of [
      ["no key", "/v1/identity", "", "{}", "POST"],
      ["wrong secret", "/v1/identity", basic({ id: boards.id, secret: "no" }), "{}", "POST"],
      ["not base64", "/v1/identity", "Basic a", "{}", "POST"],
      ["GET", "/v1/identity", basic(boards), undefined, "GET"],
      ["no such address", "/v1/nothing", basic(boards), "{}", "POST"],
      ["no such name", "/v1/constructor", basic(boards), "{}", "POST"],
      ["too large", "/v1/identity", basic(boards), large, "POST"],
      ["operator, no key", "/v1/operator/server", "", "{}", "POST"],
      ["operator, wrong key", "/v1/operator/server", "Bearer no", "{}", "POST"],
      ["operator, GET", "/v1/operator/server", `Bearer ${OWNER_KEY}`, undefined, "GET"],
      ["operator, no such address", "/v1/operator/x", `Bearer ${OWNER_KEY}`, "{}", "POST"],
      ["operator, too large", "/v1/operator/server", `Bearer ${OWNER_KEY}`, large, "POST"],
    ] as const)
      await answers.answer(name, await sendAs(c, path, key, body, method));
    for (let at = 0; at < 20; at++) await sendAs(c, "/v1/operator/server", "Bearer no", "{}");
    const last = await sendAs(c, "/v1/operator/server", `Bearer ${OWNER_KEY}`, "{}");
    await answers.answer("operator, after 20 wrong keys", last);
    await c.reset();
    await same("apis", answers.text());
  });

  test("places for programs that are neither", async () => {
    const places = transcript();
    const signed = async (body: string, at = START.getTime() / 1000, secret = "whsec_test") => {
      const text = new TextEncoder();
      const algorithm = { name: "HMAC", hash: "SHA-256" };
      const key = await crypto.subtle.importKey("raw", text.encode(secret), algorithm, false, [
        "sign",
      ]);
      const mac = await crypto.subtle.sign("HMAC", key, text.encode(`${at}.${body}`));
      return `t=${at},v1=${Buffer.from(mac).toString("hex")}`;
    };
    const paid = (more: object = {}, metadata: object = {}) =>
      JSON.stringify({
        type: "checkout.session.completed",
        data: {
          object: {
            ...{ id: "cs_1", payment_status: "paid", ...more },
            metadata: { organization: c.acme, credits: "1000", person: c.ids.ada, ...metadata },
          },
        },
      });
    const send = async (name: string, body: string, signature: string) => {
      const init = { method: "POST", body, headers: { "stripe-signature": signature } };
      await places.answer(name, await c.world.fetch("/payments/stripe", init));
    };
    for (const path of ["/healthz", "/readyz", "/payments/stripe"])
      await places.answer(path, await c.world.fetch(path));
    await send("no signature", paid(), "");
    await send("wrong secret", paid(), await signed(paid(), undefined, "other"));
    await send("too old", paid(), await signed(paid(), START.getTime() / 1000 - 301));
    await send("not JSON", "{", await signed("{"));
    await send("other", '{"type":"x"}', await signed('{"type":"x"}'));
    for (const [name, body] of [
      ["unpaid", paid({ payment_status: "unpaid" })],
      ["no credits", paid({}, { credits: "0" })],
      ["credits that are none", paid({}, { credits: "many" })],
      ["credits as a number", paid({ id: "cs_2" }, { credits: 5 })],
      ["paid", paid()],
      ["paid again", paid()],
      ["for nobody", paid({ id: "cs_3" }, { organization: "org_x" })],
    ] as const)
      await send(name, body, await signed(body));
    await send("too large", "x".repeat(513 * 1024), "");
    await places.answer("usage", await c.ada.send(`/organizations/${c.acme}/usage`));
    await places.answer("activity", await c.ada.send(`/organizations/${c.acme}/activity`));
    await c.reset();
    await same("places", places.text());
  });
});

const sendAs = (c: Cast, path: string, authorization: string, body?: string, method = "POST") =>
  c.world.fetch(path, {
    ...{ method, headers: authorization ? { authorization } : {} },
    ...(body !== undefined && { body }),
  });

/** Every field left out and with everything wrong in it, also inside lists. */
function* changes(good: object, at = ""): Generator<[string, unknown]> {
  const long = "x".repeat(3000);
  const wrong = [null, true, 5, -1, 1.5, 1e9, "", "text", long, "a\u0000b", [], ["x"], {}];
  for (const [name, value] of Object.entries(good)) {
    const { [name]: _, ...without } = good as Record<string, unknown>;
    const path = `${at}${name}`;
    if (!Array.isArray(good)) yield [`${path} left out`, without];
    for (const instead of wrong) {
      const text = JSON.stringify(instead).slice(0, 12);
      const changed = Array.isArray(good)
        ? good.with(Number(name), instead)
        : { ...good, [name]: instead };
      yield [`${path} = ${text}`, changed];
    }
    if (typeof value === "object" && value !== null)
      for (const [inner, changed] of changes(value, `${path}.`))
        yield [
          inner,
          Array.isArray(good) ? good.with(Number(name), changed) : { ...good, [name]: changed },
        ];
  }
}

holdLog();
