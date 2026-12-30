/** The addresses for signing in, and those that programs call: what holds for each of them. */
import { expect, test } from "vitest";
import { createAuth } from "../src/auth/index.ts";
import {
  agentTokens,
  Browser,
  connectAgent,
  join,
  location,
  organization,
  registerAgent,
  World,
} from "./support.ts";

async function start() {
  const world = await World.start({ mail: true });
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
