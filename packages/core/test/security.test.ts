/** Ways in that a security review found. Each of these worked once. */
import { afterEach, describe, expect, test, vi } from "vitest";
import { all, sql } from "../src/db/sql.ts";
import { type Provider, readConfig, type Sql } from "../src/index.ts";
import { pretendProvider } from "./provider.ts";
import {
  acceptAsNew,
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
  signInTo,
  testConfig,
  World,
} from "./support.ts";

const PASSWORD = "a long password";
afterEach(() => vi.unstubAllGlobals());

async function acme(options: Partial<typeof testConfig> = {}, db?: Sql) {
  const world = await World.start(options, db);
  const olive = await world.operator();
  const id = await organization(olive);
  const boards = await world.project();
  return { world, olive, id, boards };
}
const company: Provider = {
  ...{ id: "company", label: "Contoso", issuer: "https://company.example" },
  ...{ clientId: "us", clientSecret: "s", organization: "Contoso", domains: ["contoso.example"] },
};
async function withCompany() {
  const pretend = await pretendProvider(company.issuer, company.clientId);
  vi.stubGlobal("fetch", pretend.answer);
  const server = await acme({ providers: [company] });
  const signIn = async (claims: Record<string, unknown>) => {
    const browser = new Browser(server.world);
    return { browser, at: await pretend.signIn(browser, "company", claims) };
  };
  return { ...server, signIn };
}

describe("a company's sign-in provider", () => {
  const env = {
    ...{ APP_ORIGIN: "https://access.example.com", OWNER_KEY: testConfig.ownerKey },
    ...{ MASTER_KEY: testConfig.masterKey, OIDC_ISSUER: company.issuer },
    ...{ OIDC_CLIENT_ID: "id", OIDC_CLIENT_SECRET: "secret" },
  };
  const read = (more: Record<string, string>) =>
    readConfig({ ...env, ...more }, { production: true });
  const withGoogle = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };

  test("has to name its domains where others sign in too, or it could be anybody", () => {
    expect(() => read(withGoogle)).toThrow(/OIDC_DOMAINS/);
    expect(() => read({ SIGN_UP: "anyone" })).toThrow(/OIDC_DOMAINS/);
    expect(read({}).providers).toHaveLength(1);
    expect(read({ ...withGoogle, OIDC_DOMAINS: "contoso.com" }).providers).toHaveLength(2);
  });

  test("is believed when it says that an address is not verified", async () => {
    const { signIn } = await withCompany();
    const ceo = { sub: "1", name: "Ceo", email: "ceo@contoso.example" };
    expect((await signIn(ceo)).at).toBe(`${testConfig.appOrigin}/`);
    for (const no of [
      { email_verified: false },
      { xms_edov: false },
      { email_verified: "false" },
    ]) {
      const { browser, at } = await signIn({ ...ceo, sub: "666", ...no });
      expect(await browser.page(at)).toContain("did not confirm that the email address is yours");
      expect(location(await browser.send("/"))).toContain("/signin");
    }
    expect((await signIn({ ...ceo, xms_edov: true })).at).toBe(`${testConfig.appOrigin}/`);
  });

  test("only says who it is: no key to it is stored, not the second time either", async () => {
    const { world, signIn } = await withCompany();
    const bob = { sub: "7", name: "Bob", email: "bob@contoso.example" };
    for (let time = 0; time < 2; time++) {
      expect((await signIn(bob)).at).toBe(`${testConfig.appOrigin}/`);
      const accounts = await all(
        world.ports.db,
        sql`SELECT access_token, refresh_token, id_token FROM auth_account WHERE account_id = '7'`,
      );
      expect(accounts).toEqual([{ access_token: null, refresh_token: null, id_token: null }]);
    }
  });

  test("does not bring back somebody whom the operator removed", async () => {
    const { world, olive, boards, signIn } = await withCompany();
    const bob = { sub: "7", name: "Bob", email: "bob@contoso.example" };
    const first = await signIn(bob);
    const before = await signInTo(first.browser, boards);
    await olive.submit("/server/people", "remove", { person: before.claims.sub });
    const { claims } = await signInTo((await signIn(bob)).browser, boards);
    expect(await world.principals(boards, claims.sub)).toEqual([`person:${claims.sub}`]);
    // Somebody else still joins.
    const cara = await signIn({ sub: "8", name: "Cara", email: "cara@contoso.example" });
    const id = (await signInTo(cara.browser, boards)).claims.sub;
    expect(await world.principals(boards, id)).toHaveLength(3);
  });
});

test("an invitation from before does not bring back a member who was removed", async () => {
  const { world, olive, id, boards } = await acme();
  const people = `/organizations/${id}/people`;
  const bob = await join(olive, await organization(olive, "Other"), {
    ...{ name: "Bob", email: "bob@example.com" },
  });
  const person = await idOf(bob, boards);
  const item = await world.call(boards, "invite", {
    ...{ person: await idOf(olive, boards), organization: id, email: "bob@example.com" },
    ...{ about: "Plan", returnTo: `${boards.origin}/b/1` },
  });
  const link = shown(await olive.submit(people, "invite", { email: "bob@example.com" }));
  await bob.post(link);
  expect(await world.principals(boards, person)).toContain(`organization:${id}`);
  await olive.submit(people, "remove", { person });
  expect((await bob.post(item.url ?? "")).status).toBe(404);
  expect((await world.principals(boards, person)).join()).not.toContain("invite:");
});

test("an organization keeps an admin, also when the only other one steps down in the same moment", async () => {
  const interrupt = interruptible();
  const { world, olive, id, boards } = await acme({}, interrupt.db);
  const people = `/organizations/${id}/people`;
  const [oliveId, mia] = [
    await idOf(olive, boards),
    await join(olive, id, { name: "Mia", email: "mia@example.com" }),
  ];
  const miaId = await idOf(mia, boards);
  const stepDown = { do: "role", person: oliveId, role: "member" };
  for (const alone of [stepDown, { do: "remove", person: oliveId }])
    expect((await olive.post(people, alone)).status, alone.do).toBe(409);
  expect((await olive.post(`/organizations/${id}`, { do: "leave" })).status).toBe(409);

  await olive.submit(people, "role", { person: miaId, role: "admin" });
  interrupt.before("role = 'admin' AND person_id <>", () =>
    mia.submit(people, "role", { person: miaId, role: "member" }),
  );
  expect((await olive.post(people, stepDown)).status).toBe(409);
  expect(interrupt.happened()).toBe(true);
  expect(await olive.page(people)).toContain("Admin</span>");
  expect((await world.principals(boards, oliveId)).join()).toContain(`organization:${id}`);
});

test("an agent is nobody when its person is removed while it is asked about", async () => {
  const interrupt = interruptible();
  const { world, olive, id, boards } = await acme({}, interrupt.db);
  const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
  const person = await idOf(mia, boards);
  const { access_token: token } = await connectAgent(mia, boards, id);
  expect((await world.ask(boards, "agent", { token })).status).toBe(200);
  interrupt.before("m.role, o.share_outside", () =>
    olive.submit(`/organizations/${id}/people`, "remove", { person }),
  );
  const answer = await world.ask(boards, "agent", { token });
  expect(interrupt.happened()).toBe(true);
  const unknown = await world.ask(boards, "agent", { token: "nobody's" });
  expect([answer.status, await answer.json()]).toEqual([404, await unknown.json()]);
});

test("an invitation that is withdrawn while somebody accepts it lets nobody in", async () => {
  const interrupt = interruptible();
  const { world, olive, id, boards } = await acme({}, interrupt.db);
  const bob = await join(olive, await organization(olive, "Other"), {
    ...{ name: "Bob", email: "bob@example.com" },
  });
  const people = `/organizations/${id}/people`;
  const link = shown(await olive.submit(people, "invite", { email: "bob@example.com" }));
  const waiting = /name="id" value="(inv_\w+)"/.exec(await olive.page(people))?.[1] ?? "";
  interrupt.before("UPDATE invitations SET accepted_by", () =>
    olive.submit(people, "withdraw", { id: waiting }),
  );
  expect((await bob.post(link)).status).toBe(404);
  expect(interrupt.happened()).toBe(true);
  expect(await world.principals(boards, await idOf(bob, boards))).not.toContain(
    `organization:${id}`,
  );
});

test("an address can be tried a thousand times in an hour, from however many networks", async () => {
  const { world, olive, id } = await acme();
  await join(olive, id, { name: "Bob", email: "bob@example.com" });
  const from = async (address: string, password: string) => {
    const browser = Object.assign(new Browser(world), { address });
    return (await browser.post("/signin", { email: "bob@example.com", password })).status;
  };
  expect(await from("198.51.100.1", "wrong")).toBe(403);
  const count = (to: number) =>
    world.ports.db.batch([
      { sql: "UPDATE attempts SET count = ? WHERE bucket LIKE 'sign-in-to:%'", params: [to] },
    ]);
  await count(999);
  expect(await from("198.51.100.2", PASSWORD)).toBe(303);
  expect(await from("198.51.100.3", PASSWORD)).toBe(429);
});

test("who took an invitation without confirming the address is not known by it", async () => {
  const { world, olive, id, boards } = await acme();
  // Only what the operator sends counts as a proof of the address.
  const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
  const invite = async (about: string) =>
    world.call(boards, "invite", {
      ...{ person: await idOf(mia, boards), organization: id, email: "eve@example.com" },
      ...{ about, returnTo: `${boards.origin}/b/${about}` },
    });
  const { url } = await invite("one");
  const eve = await acceptAsNew(world, url ?? "", "Eve");
  // Whoever had the link chose this name. The address may be somebody else's.
  const next = await invite("two");
  expect(next).toMatchObject({ url: expect.any(String), listed: { waiting: true } });
  expect(next.listed.name).toBe("eve@example.com");
  await world.ports.db.batch([
    {
      sql: "UPDATE auth_user SET email_verified = 1 WHERE id = ?",
      params: [await idOf(eve, boards)],
    },
  ]);
  expect(await invite("three")).toMatchObject({ url: null, listed: { name: "Eve" } });
});

/** Mia holds an account with Ann's address, which nobody has confirmed. */
async function squatted(db?: Sql) {
  const all = await acme({}, db);
  const { olive, id } = all;
  const mia = await join(olive, id, { name: "Mia", email: "mia@example.com", role: "admin" });
  const fake = await join(mia, id, { name: "Not Ann", email: "ann@example.com" });
  const other = await organization(olive, "Other");
  const invitation = shown(
    await olive.submit(`/organizations/${other}/people`, "invite", { email: "ann@example.com" }),
  );
  const annAccepts = () =>
    new Browser(all.world).post(invitation, { name: "Ann", password: "the real one's" });
  return { ...all, fake, annAccepts };
}

test("the operator's sign-in link takes the account back from whoever claimed the address", async () => {
  const { world, olive, boards, fake } = await squatted();
  const key = shown(
    await fake.submit("/agents", "key", {
      ...{ name: "Kept", project: boards.id, organization: "", scope: ["read"] },
    }),
  );
  await world.call(boards, "agent", { token: key });
  const person = await idOf(fake, boards);
  const link = shown(await olive.submit("/server/people", "link", { person }));
  const ann = new Browser(world);
  expect((await ann.post(link, { password: "the real one's" })).status).toBe(303);
  await expect(world.call(boards, "agent", { token: key })).rejects.toThrow("not_found");
  expect((await signInTo(ann, boards)).claims).toMatchObject({ email_verified: true });
});

describe("while an account is taken back", () => {
  const fakeSignsIn = (world: World, password: string) =>
    new Browser(world).post("/signin", { email: "ann@example.com", password });

  test("a password change that had begun is not stored", async () => {
    const { db, before, happened } = interruptible();
    const { world, fake, annAccepts } = await squatted(db);
    before("INSERT INTO auth_account", annAccepts);
    await fake.post("/account", {
      ...{ do: "password", current: PASSWORD, password: "the squatter's" },
    });
    expect(happened()).toBe(true);
    expect((await fakeSignsIn(world, "the squatter's")).status).toBe(403);
    expect((await fakeSignsIn(world, "the real one's")).status).toBe(303);
  });

  test("a sign-in that had begun does not get a session", async () => {
    const { db, before, happened } = interruptible();
    const { world, annAccepts } = await squatted(db);
    before("auth_session", annAccepts);
    const late = new Browser(world);
    const answer = await late.post("/signin", { email: "ann@example.com", password: PASSWORD });
    expect(happened()).toBe(true);
    expect(answer.status).toBe(403);
    expect(late.cookies.size).toBe(0);
  });
});

describe("a stranger cannot shut others out", () => {
  test("of signing in, by guessing at their address from many networks", async () => {
    const { world, olive, id } = await acme();
    await join(olive, id, { name: "Mia", email: "mia@example.com" });
    const from = (network: number, password: string) => {
      const browser = new Browser(world);
      browser.address = `2001:db8:0:${network}::1`;
      return browser.post("/signin", { email: "mia@example.com", password });
    };
    await Promise.all(Array.from({ length: 120 }, (_, i) => from(i % 8, "wrong password")));
    expect((await from(99, PASSWORD)).status).toBe(303);
    // Checking a password is slow on purpose, and this checks many.
  }, 60_000);

  test("of connecting agents, by registering many", async () => {
    const world = await World.start();
    const register = (network: number) =>
      world.fetch("/oauth2/register", {
        method: "POST",
        headers: {
          ...{ "content-type": "application/json" },
          "x-forwarded-for": `2001:db8:0:${network}::1`,
        },
        body: JSON.stringify({
          ...{ client_name: "X", redirect_uris: ["http://127.0.0.1:1/cb"] },
          token_endpoint_auth_method: "none",
        }),
      });
    for (let network = 0; network < 11; network++)
      await Promise.all(Array.from({ length: 95 }, () => register(network)));
    expect((await register(99)).status).toBeLessThan(300);
    expect(await registerAgent(world)).toBeTruthy();
    // A thousand registrations, which a busy computer needs time for.
  }, 60_000);
});

test("the audit log takes a trace only when it is an id, and never what somebody wrote", async () => {
  const { world, boards } = await acme();
  const told: object[] = [];
  world.ports.audit = (entry) => void told.push(entry);
  const id = "0190cafe-0000-4000-8000-000000000001";
  for (const trace of [id, "mia@example.com", `${id} mia@example.com`])
    await world.fetch("/v1/describe", {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${boards.id}:${boards.secret}`)}`,
        "x-kit-trace": trace,
      },
      body: JSON.stringify({ principals: [] }),
    });
  const line = { operation: "describe", project: boards.id, status: 200, ms: expect.any(Number) };
  expect(told).toEqual([{ ...line, trace: id }, line, line]);
});

test("one person cannot make the server send requests without end", async () => {
  const { world, olive, boards } = await acme();
  let sent = 0;
  world.ports.outbound = async () => {
    sent++;
    return new Response("nothing", { status: 404 });
  };
  for (let i = 0; i < 60; i++)
    await askConsent(olive, `https://client.example/${i}`, { resource: boards.resource });
  expect(sent).toBeGreaterThan(0);
  expect(sent).toBeLessThanOrEqual(30);
  expect(location(await olive.send("/signin"))).toBe(`${testConfig.appOrigin}/`);
});

describe("the same reference again", () => {
  async function paid() {
    const all = await acme();
    const { world, olive, id, boards } = all;
    await olive.submit("/server/organizations", "credits", {
      ...{ organization: id, credits: "10", note: "Gift", reference: "gift" },
    });
    const person = await idOf(olive, boards);
    const reserve = () =>
      world.call(boards, "reserve", {
        ...{ organization: id, person, reference: "turn-1", what: "Work" },
        ...{ credits: 10, minutes: 30 },
      });
    const settle = (reservation: { id: string }, credits: number) =>
      world.call(boards, "settle", { id: reservation.id, credits });
    return { ...all, reserve, settle };
  }

  test("holds credits anew after work that cost nothing, or that ran out of time", async () => {
    const { world, reserve, settle } = await paid();
    const first = await reserve();
    expect(await reserve()).toEqual(first);
    expect(await settle(first, 0)).toEqual({ available: 10 });
    expect((await reserve()).available).toBe(0);
    world.ports.clock = new Date(world.ports.clock.getTime() + 31 * 60_000);
    const third = await reserve();
    expect(third.available).toBe(0);
    expect(await settle(third, 4)).toEqual({ available: 6 });
  });

  test("is refused for somebody else, which trying again does not change", async () => {
    const { world, olive, id, boards, reserve } = await paid();
    await reserve();
    const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
    await expect(
      world.call(boards, "reserve", {
        ...{ organization: id, person: await idOf(mia, boards), reference: "turn-1" },
        ...{ what: "Work", credits: 0, minutes: 30 },
      }),
    ).rejects.toThrow("invalid");
  });

  test("is refused for work that was paid", async () => {
    const { reserve, settle } = await paid();
    const reservation = await reserve();
    expect(await settle(reservation, 4)).toEqual({ available: 6 });
    await expect(reserve()).rejects.toThrow("already_paid");
    // The answer to the first may have been lost.
    expect(await settle(reservation, 4)).toEqual({ available: 6 });
  });
});

test("two links for a new password made at once leave one that works", async () => {
  const world = await World.start();
  const olive = await world.operator();
  const id = await organization(olive);
  const boards = await world.project();
  const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
  const person = await idOf(mia, boards);
  const links = await Promise.all(
    [1, 2].map(async () => shown(await olive.submit("/server/people", "link", { person }))),
  );
  const answers = await Promise.all(links.map((link) => world.fetch(new URL(link).pathname)));
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 404]);
});
