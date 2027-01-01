/** The addresses for signing in, and those that programs call: what holds for each of them. */
import { expect, test } from "vitest";
import { createAuth } from "../src/auth/index.ts";
import type { Sql } from "../src/index.ts";
import {
  agentTokens,
  askConsent,
  Browser,
  connectAgent,
  idOf,
  interruptible,
  join,
  location,
  organization,
  registerAgent,
  shown,
  World,
} from "./support.ts";

async function start(db?: Sql) {
  const world = await World.start({ mail: true }, db);
  const olive = await world.operator();
  const acme = await organization(olive);
  const boards = await world.project();
  return { world, olive, acme, boards };
}

test("programs may call theirs from any page, and nothing else can be called from elsewhere", async () => {
  const { world, olive } = await start();
  const { ports, config } = world;
  for (const [path, route] of Object.entries(createAuth({ ports, config }).routes)) {
    const asked = path.replace("*", "token");
    const preflight = await olive.send(asked, { method: "OPTIONS" });
    expect(preflight.status, path).toBe(route.program ? 204 : 405);
    for (const method of ["GET", "POST"] as const) {
      const init = { method, headers: { origin: "https://evil.example" } };
      const answer = await olive.send(asked, init);
      if (!route[method]) {
        expect(answer.status, `${method} ${path}`).toBe(405);
        expect(answer.headers.get("allow")).toBe(route.GET ? "GET" : "POST");
      } else if (method === "POST" && !route.program) expect(answer.status, path).toBe(403);
      const open = answer.headers.get("access-control-allow-origin");
      expect(open, `${method} ${path}`).toBe(route.program ? "*" : null);
      // Never together with the cookie of whoever is looking at that page.
      expect(answer.headers.get("access-control-allow-credentials")).toBeNull();
      if (answer.headers.get("content-type")?.startsWith("text/html"))
        expect(answer.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
  }
});

test("a form is refused when the browser says that another page sent it", async () => {
  const { world, olive } = await start();
  const send = (site?: string) =>
    olive.send("/account", {
      method: "POST",
      headers: { origin: world.config.appOrigin, ...(site && { "sec-fetch-site": site }) },
      body: new URLSearchParams({ do: "nothing" }),
    });
  for (const site of ["cross-site", "same-site", "none"])
    expect((await send(site)).status, site).toBe(403);
  // From our own page, or from a browser too old to say it: the form is read.
  for (const site of ["same-origin", undefined])
    expect((await send(site)).status, `${site}`).not.toBe(403);
});

test("over https the cookie of a sign-in is for this address only, and new with each sign-in", async () => {
  const world = await World.start({ appOrigin: "https://access.example.com" });
  const olive = new Browser(world);
  const signIn = async () => {
    const answer = await olive.post("/signin", {
      ...{ with: "owner-key", key: world.config.ownerKey },
      ...{ name: "Olive", email: "olive@example.com" },
    });
    expect(answer.status).toBe(303);
    return answer.headers.getSetCookie();
  };
  // Browsers take a name that begins with __Host- only over https, for "/", and without a domain.
  const name = "__Host-agent_access_session";
  expect(await signIn()).toEqual([
    expect.stringMatching(
      new RegExp(`^${name}=[^;]+; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax$`),
    ),
  ]);
  // Whoever put a cookie into this browser before does not share the session that begins now.
  const before = olive.cookies.get(name);
  await signIn();
  expect(olive.cookies.get(name)).not.toBe(before);
});

test("a client whose document or registration breaks off is refused like any other that is wrong", async () => {
  const { world, olive, boards } = await start();
  const breaking = (start: string) =>
    new ReadableStream<Uint8Array>({
      start: (body) => body.enqueue(new TextEncoder().encode(start)),
      pull: (body) => body.error(new Error("connection lost")),
    });
  for (const start of [" ", '{"client_id":"https://app.example.com/client.json"']) {
    world.ports.outbound = async () => new Response(breaking(start));
    const { page } = await askConsent(olive, "https://app.example.com/client.json", {
      resource: boards.resource,
    });
    expect(page, start).toContain("This server does not know that app");
  }
  const registered = await world.fetch("/oauth2/register", {
    ...{ method: "POST", body: breaking('{"redirect_uris":'), duplex: "half" },
  });
  expect(registered.status).toBe(400);
});

test("an agent finds every address in one document, and each of them is there", async () => {
  const { world } = await start();
  const { appOrigin } = world.config;
  const answer = await world.fetch("/.well-known/oauth-authorization-server");
  const found = (await answer.json()) as Record<string, unknown>;
  expect(found).toMatchObject({
    issuer: appOrigin,
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    scopes_supported: ["read", "write", "publish", "offline_access"],
    token_endpoint_auth_methods_supported: expect.arrayContaining(["none"]),
  });
  const addresses = Object.entries(found).filter(([name]) => name.endsWith("_endpoint"));
  expect(addresses.map(([name]) => name).sort()).toEqual([
    "authorization_endpoint",
    "registration_endpoint",
    "revocation_endpoint",
    "token_endpoint",
  ]);
  for (const [name, address] of addresses) {
    expect(String(address).startsWith(`${appOrigin}/`)).toBe(true);
    expect((await world.fetch(new URL(String(address)).pathname)).status, name).not.toBe(404);
  }
});

test("an agent can give its tokens back, and nobody else's", async () => {
  const { world, olive, acme, boards } = await start();
  const agent = await connectAgent(olive, boards, acme);
  const other = await registerAgent(world);
  const revoke = (client: string, token: string) =>
    world.fetch("/oauth2/revoke", {
      ...{ method: "POST", body: new URLSearchParams({ client_id: client, token }) },
    });
  const works = async () =>
    (await world.ask(boards, "agent", { token: agent.access_token })).status === 200;
  await revoke(other, agent.access_token);
  expect(await works()).toBe(true);
  expect((await revoke(agent.client, agent.access_token)).status).toBe(200);
  expect(await works()).toBe(false);

  const again = await connectAgent(olive, boards, acme);
  expect((await revoke(again.client, again.refresh_token ?? "")).status).toBe(200);
  expect(
    await agentTokens(world, again.client, {
      ...{ grant_type: "refresh_token", refresh_token: again.refresh_token ?? "" },
    }),
  ).toHaveProperty("error");
});

test("signing out ends this browser and no other", async () => {
  const { world, olive, acme } = await start();
  const mia = await join(olive, acme, { name: "Mia", email: "mia@example.com" });
  const phone = new Browser(world);
  await phone.post("/signin", { email: "mia@example.com", password: "a long password" });
  const stolen = new Browser(world);
  for (const [name, value] of phone.cookies) stolen.cookies.set(name, value);
  expect((await phone.post("/signout", {}, "https://evil.example")).status).toBe(403);
  expect((await phone.send("/")).status).toBe(200);
  expect(location(await phone.post("/signout"))).toBe(`${world.config.appOrigin}/signin`);
  // Also for whoever copied the cookie before.
  for (const each of [phone, stolen]) expect(location(await each.send("/"))).toContain("/signin");
  expect((await mia.send("/")).status).toBe(200);
});

test("the page for a sign-in that failed says only what we wrote", async () => {
  const { world } = await start();
  const page = (error: string) =>
    new Browser(world).page(`/signin/error?error=${encodeURIComponent(error)}`);
  expect(await page("access_denied")).toContain("Sign-in was cancelled.");
  for (const error of ["<b>Call 555</b>", "Call 555", "constructor", ""]) {
    const text = await page(error);
    expect(text).not.toContain("Call 555");
    expect(text).not.toContain("function");
    expect(text).toContain("try again");
  }
});

test("guessing a password or registering apps ends for that network, and only there", async () => {
  const { world, olive, acme } = await start();
  await join(olive, acme, { name: "Mia", email: "mia@example.com" });
  const eve = new Browser(world);
  eve.address = "192.0.2.9";
  const signIn = async (password: string) =>
    (await eve.post("/signin", { email: "mia@example.com", password })).status;
  // At once, because counting after looking would let all of them through.
  const guesses = await Promise.all(Array.from({ length: 23 }, () => signIn("a guess at it")));
  expect(guesses.sort()).toEqual([...Array(20).fill(403), 429, 429, 429]);
  // Or the guess that is right would still show.
  expect(await signIn("a long password")).toBe(429);
  eve.address = "198.51.100.7";
  expect(await signIn("a long password")).toBe(303);

  const register = async (address: string) =>
    (
      await world.fetch("/oauth2/register", {
        ...{ method: "POST", body: "{}" },
        headers: { "x-forwarded-for": address, "content-type": "application/json" },
      })
    ).status;
  for (let time = 0; time < 100; time++) expect(await register("192.0.2.9")).toBe(400);
  expect([await register("192.0.2.9"), await register("198.51.100.7")]).toEqual([429, 400]);
});

test("a link to choose a password can be opened again, and used once, however close together", async () => {
  const { db, before, happened } = interruptible();
  const { world, olive, acme, boards } = await start(db);
  const mia = await join(olive, acme, { name: "Mia", email: "mia@example.com" });
  const person = await idOf(mia, boards);
  const link = shown(await olive.submit("/server/people", "link", { person }));
  for (let time = 0; time < 2; time++)
    expect(await new Browser(world).page(link)).toContain("mia@example.com");
  const use = async (password: string) =>
    (await new Browser(world).post(link, { password })).status;
  let other = 0;
  before("auth_account", async () => {
    other = await use("chosen by Mia");
  });
  // Whose password is saved first has used it. The other one changes nothing.
  expect([await use("somebody else's"), other]).toEqual([404, 303]);
  expect(happened()).toBe(true);
  const signIn = async (password: string) =>
    (await new Browser(world).post("/signin", { email: "mia@example.com", password })).status;
  expect([await signIn("chosen by Mia"), await signIn("somebody else's")]).toEqual([303, 403]);
  expect((await new Browser(world).send(link)).status).toBe(404);
});

// The three steps of a refresh that change something. Another one goes through just before each.
test.each([
  ["is given out", "SET revoked"],
  ["is stored", "INSERT INTO auth_oauth_refresh_token"],
  ["can be asked for again", "SET rotation_replay_response"],
])(
  "an agent that refreshes twice at one moment has one token that works, also when the second comes before the first %s",
  async (_, step) => {
    const { db, before, happened } = interruptible();
    const { world, olive, acme, boards } = await start(db);
    const { client, refresh_token = "" } = await connectAgent(olive, boards, acme);
    const refresh = () =>
      agentTokens(world, client, { grant_type: "refresh_token", refresh_token });
    let second: Awaited<ReturnType<typeof refresh>> | undefined;
    before(step, async () => {
      second = await refresh();
    });
    const first = await refresh();
    expect(happened()).toBe(true);
    const given = new Set([first, second].flatMap((each) => each?.access_token ?? []));
    expect(given.size).toBe(1);
    for (const token of given) expect((await world.ask(boards, "agent", { token })).ok).toBe(true);
  },
);
