import { getAuthTables } from "better-auth/db";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentServer, authSecret, projectServer, providerServer } from "../src/auth/server.ts";
import { all } from "../src/db/sql.ts";
import type { Provider } from "../src/index.ts";
import { pretendProvider } from "./provider.ts";
import {
  AGENT_CALLBACK,
  acceptAsNew,
  agentTokens,
  askConsent,
  Browser,
  connectAgent,
  idOf,
  join,
  location,
  OWNER_KEY,
  organization,
  problem,
  registerAgent,
  shown,
  signInTo,
  testConfig,
  World,
} from "./support.ts";

const APP = testConfig.appOrigin;
const HOUR = 60 * 60 * 1000;
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function acme(options: Partial<typeof testConfig> = {}) {
  const world = await World.start(options);
  const olive = await world.operator();
  const id = await organization(olive);
  const boards = await world.project();
  return { world, olive, id, boards };
}

describe("on a server with passwords", () => {
  test("the first owner key makes the operator, and later ones sign the same person in", async () => {
    const world = await World.start();
    expect(await new Browser(world).page("/signin")).toContain("Set up this server");
    const olive = await world.operator();
    expect(await olive.page("/")).toContain("Hello, Olive Owner");
    const again = new Browser(world);
    await again.post("/signin", {
      ...{ with: "owner-key", key: OWNER_KEY, name: "Eve", email: "eve@example.com" },
    });
    expect(await again.page("/")).toContain("Hello, Olive Owner");
    const wrong = await new Browser(world).post("/signin", { with: "owner-key", key: "guess" });
    expect(wrong.status).toBe(403);
  });

  test("an invited person chooses a password and signs in with it later", async () => {
    const { world, olive, id } = await acme();
    await join(olive, id, { name: "Mia", email: "Mia@Example.com" });
    const signIn = (password: string, email = "mia@example.com") =>
      new Browser(world).post("/signin", { email, password, return: "/agents" });
    expect(location(await signIn("a long password"))).toBe(`${APP}/agents`);
    const wrong = await signIn("another password");
    const nobody = await signIn("a long password", "nobody@example.com");
    expect([wrong.status, nobody.status]).toEqual([403, 403]);
    expect(problem(await wrong.text())).toBe(problem(await nobody.text()));
  });

  test("an invitation works once, only for its address, and not after 14 days", async () => {
    const { world, olive, id } = await acme();
    const page = await olive.submit(`/organizations/${id}/people`, "invite", {
      email: "mia@example.com",
      role: "admin",
    });
    const link = shown(page);
    const gus = await join(olive, id, { name: "Gus", email: "gus@example.com" });
    expect(await gus.page(link)).toContain("this one is not for you");
    expect(problem(await (await gus.post(link)).text())).toContain("is for mia@example.com");
    const mia = await acceptAsNew(world, link, "Mia");
    expect(await mia.page(`/organizations/${id}/settings`)).toContain("Save sharing");
    expect((await new Browser(world).send(link)).status).toBe(404);

    const late = shown(
      await olive.submit(`/organizations/${id}/people`, "invite", { email: "late@example.com" }),
    );
    world.ports.clock = new Date(Date.now() + 15 * 24 * HOUR);
    expect((await new Browser(world).send(late)).status).toBe(404);
  });

  test("the link of a member proves no address, and the operator's takes the account back", async () => {
    const { world, olive, id, boards } = await acme();
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com", role: "admin" });
    // Mia opens her own invitation for Ann, and so holds an account with Ann's address.
    const fake = await join(mia, id, { name: "Not Ann", email: "ann@example.com" });
    const { claims } = await signInTo(fake, boards);
    expect(claims).toMatchObject({ email: "ann@example.com", email_verified: false });
    const { access_token: token } = await connectAgent(fake, boards, id);

    const other = await organization(olive, "Other");
    const ann = await join(olive, other, { name: "Ann", email: "ann@example.com" });
    expect((await signInTo(ann, boards)).claims).toMatchObject({
      sub: claims.sub,
      email_verified: true,
    });
    expect(location(await fake.send("/"))).toContain("/signin");
    await expect(world.call(boards, "agent", { token })).rejects.toThrow("not_found");
    const { signedOutAt } = await world.call(boards, "identity", { person: claims.sub });
    expect(signedOutAt).not.toBeNull();
    const old = await new Browser(world).post("/signin", {
      ...{ email: "ann@example.com", password: "another password" },
    });
    expect(old.status).toBe(403);
  });

  test("the operator can help someone who forgot their password", async () => {
    const { world, olive, id, boards } = await acme();
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
    const person = await idOf(mia, boards);
    const link = shown(await olive.submit("/server/people", "link", { person }));
    const browser = new Browser(world);
    expect((await browser.post(link, { password: "short" })).status).toBe(400);
    expect((await browser.post(link, { password: "a brand new password" })).status).toBe(303);
    expect(await browser.page("/")).toContain("Hello, Mia");
    expect(location(await mia.send("/"))).toContain("/signin");
    expect((await browser.post(link, { password: "a brand new password" })).status).toBe(404);
    expect((await browser.post("/server/people", { do: "link", person })).status).toBe(403);
  });

  test("guessing is slowed down for one network, and forms on other sites are refused", async () => {
    const { world, olive } = await acme();
    const eve = new Browser(world);
    eve.address = "192.0.2.9";
    const guess = () => eve.post("/signin", { with: "owner-key", key: "guess" });
    for (let i = 0; i < 20; i++) expect((await guess()).status).toBe(403);
    expect((await guess()).status).toBe(429);
    eve.address = "198.51.100.7";
    expect((await guess()).status).toBe(403);
    for (const origin of ["https://evil.example", null, "null"])
      expect((await olive.post("/", { do: "create", name: "Evil" }, origin)).status).toBe(403);
    expect(await olive.page("/")).not.toContain("Evil");
  });

  test("a return address never leads to another site", async () => {
    const { olive } = await acme();
    for (const to of ["https://evil.example/", "//evil.example", "/\\evil.example", "javascript:1"])
      expect(
        new URL(location(await olive.send(`/signin?return=${encodeURIComponent(to)}`))).origin,
      ).toBe(APP);
  });
});

describe("a project", () => {
  test("learns who signed in from a token that any library can check", async () => {
    const { world, olive, id, boards } = await acme();
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
    const { claims, tokens } = await signInTo(mia, boards);
    expect(claims).toMatchObject({
      ...{ iss: APP, aud: boards.id, nonce: "n", name: "Mia", email: "mia@example.com" },
      email_verified: true,
    });
    const found = (await (await world.fetch("/.well-known/openid-configuration")).json()) as {
      [name: string]: unknown;
    };
    expect(found).toMatchObject({
      issuer: APP,
      jwks_uri: `${APP}/jwks`,
      registration_endpoint: `${APP}/oauth2/register`,
      scopes_supported: expect.arrayContaining(["openid", "read"]),
    });
    const { keys } = (await (await world.fetch("/jwks")).json()) as { keys: JsonWebKey[] };
    expect(JSON.stringify(keys)).not.toContain('"d"');
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", keys[0] as JsonWebKey, algorithm, false, [
      "verify",
    ]);
    const [head, body, signature = ""] = tokens.id_token?.split(".") ?? [];
    const bytes = Uint8Array.from(
      atob(signature.replaceAll("-", "+").replaceAll("_", "/")),
      (char) => char.charCodeAt(0),
    );
    const signed = new TextEncoder().encode(`${head}.${body}`);
    expect(await crypto.subtle.verify(algorithm, key, bytes, signed)).toBe(true);
    const userinfo = await world.fetch("/oauth2/userinfo", {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(await userinfo.json()).toMatchObject({ sub: claims.sub, email: "mia@example.com" });
    // What signs a person in to a project is no agent's token.
    await expect(world.call(boards, "agent", { token: tokens.access_token })).rejects.toThrow(
      "not_found",
    );
  });

  test("sends someone who is not signed in to the sign-in page, which may lead back to it", async () => {
    const { world, boards } = await acme();
    const query = new URLSearchParams({
      ...{ client_id: boards.id, redirect_uri: boards.callback, response_type: "code" },
      ...{ scope: "openid", code_challenge: "c".repeat(43), code_challenge_method: "S256" },
    });
    const page = await new Browser(world).send(`/oauth2/authorize?${query}`);
    const signIn = await new Browser(world).send(location(page));
    // Otherwise Chrome stops the redirect that follows the form.
    expect(signIn.headers.get("content-security-policy")).toContain(
      `form-action 'self' ${boards.origin};`,
    );
    const silent = await new Browser(world).send(`/oauth2/authorize?${query}&prompt=none`);
    expect(location(silent)).toMatch(new RegExp(`^${boards.callback}\\?.*error=login_required`));
  });

  test("can run on this computer without https, and nowhere else", async () => {
    const { world, olive } = await acme();
    const notes = await world.project("Notes", ["read"], "http://localhost:8790");
    expect((await signInTo(olive, notes)).claims).toMatchObject({ aud: notes.id });
  });

  test("cannot have people sent to an address it did not register", async () => {
    const { olive, boards } = await acme();
    await expect(
      signInTo(olive, { ...boards, callback: "https://evil.example/cb" }),
    ).rejects.toThrow("/signin/error");
  });

  test("needs its secret, and only the operator connects or disconnects one", async () => {
    const { world, olive, id, boards } = await acme();
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
    const person = await idOf(mia, boards);
    for (const wrong of [
      { ...boards, secret: "secret_x" },
      { id: "", secret: "" },
    ])
      expect((await world.ask(wrong, "identity", { person })).status).toBe(401);
    expect((await mia.send("/server/projects")).status).toBe(403);
    await expect(
      mia.submit("/server/projects", "disconnect", { project: boards.id }),
    ).rejects.toThrow();
    await olive.submit("/server/projects", "disconnect", { project: boards.id });
    expect((await world.ask(boards, "identity", { person })).status).toBe(401);
    await expect(signInTo(mia, boards)).rejects.toThrow();
  });
});

describe("an agent", () => {
  test("asks for one project, and gets what its person leaves checked, for one organization", async () => {
    const { world, olive, id, boards } = await acme();
    const other = await world.project("Sites", ["read", "publish"]);
    const second = await organization(olive, "Second");
    const client = await registerAgent(world);
    const { page } = await askConsent(olive, client, { resource: boards.resource });
    expect(page).toContain("Allow Claude to use Boards?");
    expect(page).toContain("a program on this computer");
    expect(page).not.toContain('value="publish"');

    const { access_token: token } = await connectAgent(olive, boards, id, ["read"], client);
    const agent = await world.call(boards, "agent", { token });
    expect(agent).toMatchObject({ agent: { name: "Claude" }, scopes: ["read"], organization: id });
    expect(agent.organizations.map((o) => o.id)).toEqual([id]);
    expect(agent.principals.join()).not.toContain(second);
    expect(agent.principals.join()).not.toContain("person:");
    await expect(world.call(other, "agent", { token })).rejects.toThrow("not_found");

    // Without an organization it sees none.
    const own = await connectAgent(olive, boards, "", ["read"]);
    const alone = await world.call(boards, "agent", { token: own.access_token });
    expect(alone).toMatchObject({ organization: null, organizations: [] });
    expect(alone.principals).toEqual([`person:${olive.id || (await idOf(olive, boards))}`]);
  });

  test("stays connected by refreshing, until the person removes it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const { world, olive, id, boards } = await acme();
    const { client, access_token, refresh_token = "" } = await connectAgent(olive, boards, id);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    await expect(world.call(boards, "agent", { token: access_token })).rejects.toThrow("not_found");
    const refresh = (token: string) =>
      agentTokens(world, client, { grant_type: "refresh_token", refresh_token: token });
    const next = await refresh(refresh_token);
    expect(await world.call(boards, "agent", { token: next.access_token })).toMatchObject({
      scopes: ["read", "write"],
    });
    const connection = /name="id" value="(con_\w+)"/.exec(await olive.page("/agents"))?.[1] ?? "";
    await olive.submit("/agents", "remove", { id: connection });
    await expect(world.call(boards, "agent", { token: next.access_token })).rejects.toThrow(
      "not_found",
    );
    expect(await refresh(next.refresh_token ?? "")).toHaveProperty("error");
  });

  test("a changed answer replaces the one before, and its tokens end", async () => {
    const { world, olive, id, boards } = await acme();
    const before = await connectAgent(olive, boards, id);
    const after = await connectAgent(olive, boards, id, ["read"], before.client);
    await expect(world.call(boards, "agent", { token: before.access_token })).rejects.toThrow();
    expect(await world.call(boards, "agent", { token: after.access_token })).toMatchObject({
      scopes: ["read"],
    });
  });

  test("reaches any address below the registered one, and one app keeps several of them", async () => {
    const { world, olive, id, boards } = await acme();
    const at = (path: string) => ({ ...boards, resource: `${boards.resource}${path}` });
    const one = await connectAgent(olive, at("/one"), id);
    const two = await connectAgent(olive, at("/two"), id, undefined, one.client);
    const [first, second] = await Promise.all(
      [one, two].map(({ access_token: token }) => world.call(boards, "agent", { token })),
    );
    expect(first).toEqual(second);
    // Codex and others name the address again when they refresh.
    const next = await agentTokens(world, one.client, {
      ...{ grant_type: "refresh_token", refresh_token: one.refresh_token ?? "" },
      resource: at("/one").resource,
    });
    expect(await world.call(boards, "agent", { token: next.access_token })).toEqual(first);

    // Another organization is another answer, and so is not staying signed in.
    const other = await organization(olive, "Second");
    await connectAgent(olive, at("/three"), other, undefined, one.client);
    await expect(world.call(boards, "agent", { token: next.access_token })).rejects.toThrow();
    const still = await connectAgent(olive, boards, id);
    await connectAgent(olive, boards, id, ["read", "write"], still.client);
    await expect(world.call(boards, "agent", { token: still.access_token })).rejects.toThrow();

    for (const resource of [`${boards.origin}/mcpx`, `${boards.origin}/mcp/../admin`, "mcp"]) {
      const { page } = await askConsent(olive, one.client, { resource });
      expect(page).not.toContain("Allow Claude");
    }
  });

  test("cannot be allowed for an organization its person is not in, or with a changed request", async () => {
    const { world, olive, id, boards } = await acme();
    const second = await organization(olive, "Second");
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
    const client = await registerAgent(world);
    const { request } = await askConsent(mia, client, { resource: boards.resource });
    const answer = (form: Record<string, string>) =>
      mia.post("/oauth2/consent", {
        request,
        scope: "read",
        organization: id,
        answer: "allow",
        ...form,
      });
    expect((await answer({ organization: second })).status).toBe(403);
    expect((await answer({ request: request.replace("scope=read", "scope=publish") })).status).toBe(
      400,
    );
    expect((await answer({ scope: "offline_access" })).status).toBe(400);
    expect(location(await answer({ answer: "deny" }))).toContain(
      `${AGENT_CALLBACK}?error=access_denied`,
    );
  });

  test("cannot register itself as a project, or skip the question", async () => {
    const { world, olive, boards } = await acme();
    expect(
      await registerAgent(world, { skip_consent: true, client_id: "project_mine" }),
    ).not.toMatch(/^project_/);
    const client = await registerAgent(world);
    const { page } = await askConsent(olive, client, { resource: boards.resource, prompt: "none" });
    expect(page).toContain("Allow Claude to use Boards?");
    const { page: unknown } = await askConsent(olive, client, {
      resource: "https://x.example/mcp",
    });
    expect(unknown).not.toContain("Allow Claude");
  });

  test("a key works the same way, for one project", async () => {
    const { world, olive, id, boards } = await acme();
    const other = await world.project("Sites");
    const page = await olive.submit("/agents", "key", {
      ...{ name: "Script", project: boards.id, organization: id, scope: ["read", "publish"] },
    });
    const token = shown(page);
    expect(await world.call(boards, "agent", { token })).toMatchObject({
      ...{ agent: { name: "Script" }, scopes: ["read"], organization: id },
    });
    await expect(world.call(other, "agent", { token })).rejects.toThrow("not_found");
    expect(await olive.page("/agents")).not.toContain(token);
  });
});

describe("with Agent Kit", () => {
  async function start() {
    const { world, olive, id, boards } = await acme();
    const kit = await world.project("Kit", ["read", "write", "publish"]);
    world.config.kit = {
      gateway: kit.id,
      grants: [{ target: boards.id, principals: [`organization:${id}`], scopes: ["read"] }],
    };
    return { world, olive, id, boards, kit };
  }

  test("each organization has its own product choices", async () => {
    const { world, olive, kit, boards, id } = await start();
    const second = await organization(olive, "Elsewhere");
    const other = await world.project("Kanban", ["read", "write"], "https://kanban.example.com");
    world.config.kit?.grants.push({
      target: other.id,
      principals: [`organization:${second}`],
      scopes: ["read"],
    });
    const { page } = await askConsent(olive, await registerAgent(world), {
      resource: kit.resource,
      scope: "read write",
    });
    expect(page).toContain(`name="product.${id}" value="${boards.id}"`);
    expect(page).not.toContain(`name="product.${id}" value="${other.id}"`);
    expect(page).toContain(`name="product.${second}" value="${other.id}"`);
  });
  test("publishing is something that people have to choose", async () => {
    const { world, olive, kit, boards } = await start();
    const client = await registerAgent(world);
    const box = (page: string, scope: string) =>
      new RegExp(`<input[^>]*name="scope"[^>]*value="${scope}"[^>]*>`).exec(page)?.[0];
    const { page } = await askConsent(olive, client, {
      ...{ resource: kit.resource, scope: "read write publish" },
    });
    expect(box(page, "write")).toContain("checked");
    expect(box(page, "publish")).toBeDefined();
    expect(box(page, "publish")).not.toContain("checked");
    const query = new URLSearchParams({
      ...{ project: boards.id, resource: kit.resource, return: boards.origin },
    });
    const asked = await olive.page(`/agents/allow?${query}`);
    expect(box(asked, "publish")).not.toContain("checked");
  });

  test("a key is not made for Kit, because nobody could choose its products", async () => {
    const { olive, id, kit, boards } = await start();
    const options = /<select[^>]*name="project"[\s\S]*?<\/select>/.exec(
      await olive.page("/agents"),
    )?.[0];
    expect(options).toContain(boards.id);
    expect(options).not.toContain(kit.id);
    const answer = await olive.post("/agents", {
      ...{ do: "key", name: "Script", project: kit.id, organization: id, scope: ["read"] },
    });
    expect(answer.status).toBe(400);
    expect(await answer.text()).toContain("Make a key for each product");
  });
});

describe("with a sign-in provider", () => {
  const google: Provider = {
    ...{ id: "google", label: "Google", issuer: "https://google.example" },
    ...{ clientId: "us", clientSecret: "s" },
  };
  const entra: Provider = {
    ...{ id: "company", label: "Contoso", issuer: "https://entra.example" },
    ...{ clientId: "us", clientSecret: "s", organization: "Contoso", domains: ["contoso.example"] },
  };
  const verified = (name: string, domain = "gmail.example") => ({
    ...{ sub: name, name, email: `${name}@${domain}`, email_verified: true },
  });
  async function start(provider: Provider, options: Partial<typeof testConfig> = {}) {
    const pretend = await pretendProvider(provider.issuer, provider.clientId);
    vi.stubGlobal("fetch", pretend.answer);
    const all = await acme({ providers: [provider], ...options });
    const signIn = async (
      person: Record<string, unknown>,
      browser = new Browser(all.world),
      to = "/",
    ) => {
      const at = await pretend.signIn(browser, provider.id, person, to);
      return { browser, at };
    };
    return { ...all, signIn };
  }

  test("a stranger signs up with Google, makes an organization and invites somebody", async () => {
    const { world, signIn, boards } = await start(google, { signUp: "anyone" });
    const { browser: ann } = await signIn(verified("ann"));
    const id = await organization(ann, "Ann & Co");
    const link = shown(
      await ann.submit(`/organizations/${id}/people`, "invite", { email: "bob@gmail.example" }),
    );
    const { browser: bob } = await signIn(verified("bob"), undefined, new URL(link).pathname);
    expect(await bob.page(link)).toContain("Accept");
    expect(location(await bob.post(link))).toBe(`${APP}/`);
    expect(await world.principals(boards, await idOf(bob, boards))).toContain(`organization:${id}`);
    expect((await bob.send(`/organizations/${id}/settings`)).status).toBe(403);
    // Someone who is not in it cannot tell that it exists.
    const { browser: eve } = await signIn(verified("eve"));
    expect((await eve.send(`/organizations/${id}`)).status).toBe(404);
    expect((await eve.send("/organizations/org_none")).status).toBe(404);
  });

  test("on a server by invitation, only an invited address gets an account", async () => {
    const { olive, id, signIn } = await start(google);
    expect((await signIn(verified("eve"))).at).toContain("error=not_invited");
    await olive.submit(`/organizations/${id}/people`, "invite", { email: "ann@gmail.example" });
    expect((await signIn(verified("ann"))).at).toBe(`${APP}/`);
    expect((await signIn({ ...verified("ann"), email_verified: false })).at).toContain(
      "error=email_not_verified",
    );
    // Passwords are off, so nobody can go around the provider.
    const direct = await olive.world.fetch("/signin", {
      method: "POST",
      headers: { origin: APP },
      body: new URLSearchParams({ email: "ann@gmail.example", password: "x" }),
    });
    expect(direct.status).toBe(200);
    expect(direct.headers.getSetCookie()).toEqual([]);
  });

  test("a company account puts people in the company's organization, once", async () => {
    const { world, olive, signIn, boards } = await start(entra);
    // Entra ID sends no `email_verified`. The domain is named in the settings, so it is believed.
    const person = { sub: "1", name: "Cara", email: "cara@contoso.example" };
    const { browser: cara } = await signIn(person);
    const { claims } = await signInTo(cara, boards);
    expect(claims.email_verified).toBe(true);
    const { organizations } = await world.call(boards, "identity", { person: claims.sub });
    expect(organizations).toMatchObject([{ name: "Contoso", role: "member" }]);
    const contoso = organizations[0]?.id;

    await olive.submit(`/organizations/${contoso}/people`, "remove", { person: claims.sub });
    await signIn(person, cara);
    expect((await world.call(boards, "identity", { person: claims.sub })).organizations).toEqual(
      [],
    );

    expect((await signIn(verified("eve", "evil.example"))).at).toContain(
      "error=domain_not_allowed",
    );
    // The operator runs it until they name an admin.
    expect(await olive.page(`/organizations/${contoso}/people`)).toContain("Olive Owner");
  });

  test("a confirmed address takes the account from whoever claimed it first", async () => {
    // The server had passwords before, and someone made an account for Ann's address.
    const before = await acme();
    const mia = await join(before.olive, before.id, {
      ...{ name: "Mia", email: "mia@example.com", role: "admin" },
    });
    const fake = await join(mia, before.id, { name: "Not Ann", email: "ann@gmail.example" });
    const pretend = await pretendProvider(google.issuer, google.clientId);
    vi.stubGlobal("fetch", pretend.answer);
    const world = await World.start({ providers: [google] }, before.world.ports.db);
    const ann = new Browser(world);
    expect(await pretend.signIn(ann, "google", verified("ann"))).toBe(`${APP}/`);
    expect((await signInTo(ann, before.boards)).claims).toMatchObject({ email_verified: true });
    expect(location(await fake.send("/"))).toContain("/signin");
  });
});

test("every field that better-auth knows has a column", async () => {
  const world = await World.start({
    providers: [
      { id: "google", label: "G", issuer: "https://g.example", clientId: "a", clientSecret: "b" },
    ],
  });
  const pretend = await pretendProvider("https://g.example", "a");
  vi.stubGlobal("fetch", pretend.answer);
  const secret = await authSecret(world.config);
  const no = async () => false;
  const servers = [
    agentServer(world, secret, no),
    projectServer(world, secret),
    providerServer(world, secret, no),
  ];
  const snake = (name: string) => name.replace(/[A-Z]+/g, (letters) => `_${letters.toLowerCase()}`);
  for (const { options } of servers)
    for (const [model, { fields }] of Object.entries(getAuthTables(options))) {
      const name = `auth_${snake(model)}`;
      const columns = await all<{ name: string }>(world.ports.db, {
        sql: `SELECT name FROM pragma_table_info('${name}')`,
      });
      expect(
        columns.map((column) => column.name),
        name,
      ).toEqual(expect.arrayContaining(Object.keys(fields).map(snake)));
    }
});

describe("a project that works in another", () => {
  test("gets passes once the person allowed it, until they take it back", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const { world, olive, id, boards } = await acme();
    const chat = await world.project("Chat");
    const person = await idOf(olive, boards);
    const asked = { person, resource: boards.resource };
    expect(await world.call(chat, "reachable", { person })).toEqual([
      { name: "Boards", resource: boards.resource, scopes: ["read", "write"], allowed: null },
    ]);
    await expect(world.call(chat, "pass", asked)).rejects.toThrow("forbidden");

    const back = `${chat.origin}/chat/1`;
    const page = `/agents/allow?${new URLSearchParams({ project: chat.id, resource: boards.resource, return: back })}`;
    expect(await olive.page(page)).toContain("Allow Chat to use Boards?");
    const answer = await olive.post(page, { do: "allow", organization: id, scope: ["read"] });
    expect(location(answer)).toBe(back);
    expect(await world.call(chat, "reachable", { person })).toMatchObject([
      { allowed: { organization: id, scopes: ["read"] } },
    ]);

    const { token } = await world.call(chat, "pass", asked);
    const agent = await world.call(boards, "agent", { token });
    expect(agent).toMatchObject({ agent: { name: "Chat" }, scopes: ["read"], organization: id });
    expect(agent.person.id).toBe(person);
    // It opens nothing else, and not even the project that asked for it.
    const sites = await world.project("Sites");
    for (const other of [chat, sites])
      await expect(world.call(other, "agent", { token })).rejects.toThrow("not_found");
    // The other way round, and for somebody else, nobody allowed anything.
    await expect(world.call(boards, "pass", { person, resource: chat.resource })).rejects.toThrow(
      "forbidden",
    );
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
    await expect(
      world.call(chat, "pass", { ...asked, person: await idOf(mia, boards) }),
    ).rejects.toThrow("forbidden");

    vi.setSystemTime(Date.now() + 11 * 60_000);
    await expect(world.call(boards, "agent", { token })).rejects.toThrow("not_found");
    const next = await world.call(chat, "pass", asked);
    const connection = /name="id" value="(con_\w+)"/.exec(await olive.page("/agents"))?.[1] ?? "";
    await olive.submit("/agents", "remove", { id: connection });
    await expect(world.call(boards, "agent", { token: next.token })).rejects.toThrow("not_found");
    await expect(world.call(chat, "pass", asked)).rejects.toThrow("forbidden");
  });

  test("a link that names one project leads nowhere else, and only a person can allow it", async () => {
    const { world, olive, id, boards } = await acme();
    const chat = await world.project("Chat");
    const link = (more: Record<string, string>) =>
      `/agents/allow?${new URLSearchParams({
        ...{ project: chat.id, resource: boards.resource, return: `${chat.origin}/`, ...more },
      })}`;
    const wrongs: Record<string, string>[] = [
      { return: "https://evil.example.com/" },
      { return: "javascript:alert(1)" },
      { project: boards.id, return: `${boards.origin}/` },
      { project: "project_unknown" },
      { resource: `${boards.resource}/x` },
    ];
    for (const wrong of wrongs) {
      const form = { do: "allow", organization: id, scope: ["read"] };
      expect((await olive.send(link(wrong))).status).toBe(400);
      expect((await olive.post(link(wrong), form)).status).toBe(400);
      expect((await olive.post(link({}), form, "https://evil.example.com")).status).toBe(403);
    }
    const person = await idOf(olive, boards);
    await expect(world.call(chat, "pass", { person, resource: boards.resource })).rejects.toThrow(
      "forbidden",
    );
  });

  test("loses what people allowed it when it is disconnected", async () => {
    const { world, olive, id, boards } = await acme();
    const chat = await world.project("Chat");
    const person = await idOf(olive, boards);
    await olive.post(
      `/agents/allow?${new URLSearchParams({ project: chat.id, resource: boards.resource, return: chat.origin })}`,
      { do: "allow", organization: id, scope: ["read"] },
    );
    const { token } = await world.call(chat, "pass", { person, resource: boards.resource });
    await olive.submit("/server/projects", "disconnect", { project: chat.id });
    await expect(world.call(boards, "agent", { token })).rejects.toThrow("not_found");
  });
});
