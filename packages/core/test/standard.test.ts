/** Products that every new organization gets by itself. Concurrent changes are in conformance.ts. */
import type { OperatorApi, Permit, Scope } from "@agent-access/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Provider } from "../src/index.ts";
import { pretendProvider } from "./provider.ts";
import {
  Browser,
  connectAgent,
  organization,
  type Project,
  shown,
  type testConfig,
  World,
} from "./support.ts";

afterEach(() => vi.unstubAllGlobals());

const google: Provider = {
  ...{ id: "google", label: "Google", issuer: "https://accounts.google.example" },
  ...{ clientId: "us", clientSecret: "s" },
};
async function start(provider: Provider, options: Partial<typeof testConfig> = {}) {
  const pretend = await pretendProvider(provider.issuer, provider.clientId);
  vi.stubGlobal("fetch", pretend.answer);
  const world = await World.start({ providers: [provider], ...options });
  const olive = await world.operator();
  const signIn = async (name: string, to = "/") => {
    const browser = new Browser(world);
    const person = { sub: name, email: `${name}@example.com`, email_verified: true, name };
    await pretend.signIn(browser, provider.id, person, to);
    return browser;
  };
  const tables = await world.project("Tables", ["read", "write", "publish"]);
  const kit = await world.gateway(["read", "write", "publish"]);
  const standard = (project: Project, scopes: Scope[], existing?: boolean) =>
    world.operate("standard", { project: project.id, scopes, existing });
  const server = async () =>
    (await world.operate("server", {})) as OperatorApi["server"]["output"] & { permits: Permit[] };
  /** What everybody in this organization may do with it. */
  const given = async (id: string, project = tables) =>
    (await server()).permits.find(
      (one) => one.project === project.id && one.principal === `organization:${id}`,
    )?.scopes;
  /** What an agent gets that is connected with the boxes as they are, and these others. */
  const inKit = async (browser: Browser, id: string, ...more: Project[]) => {
    const products = ["*", ...more.map((one) => one.id)];
    const { access_token: token } = await connectAgent(
      browser,
      kit,
      id,
      undefined,
      undefined,
      products,
    );
    const found = await world.call(kit, "products", { token });
    return found.map(({ handle, scopes }) => [handle, scopes]);
  };
  return { world, olive, signIn, tables, standard, server, given, inKit };
}

test("whoever signs up and makes an organization can use them, and so can those they invite", async () => {
  const { world, signIn, tables, standard, inKit } = await start(google, { signUp: "anyone" });
  const memory = await world.project("Memory", ["read", "write"], undefined, "/mcp", "personal");
  await world.project("Sites");
  await standard(tables, ["read", "write"]);
  await standard(memory, ["read", "write"]);

  // From here on, nobody who runs the server does anything.
  const ann = await signIn("ann");
  const id = await organization(ann, "Ann & Co");
  expect(await ann.page(`/organizations/${id}/products`)).toContain("Tables</th>");
  expect(await inKit(ann, id)).toEqual([["tables", ["read", "write"]]]);
  // What is personal is there too, for each person who wants it.
  expect(await inKit(ann, id, memory)).toEqual([
    ["memory", ["read", "write"]],
    ["tables", ["read", "write"]],
  ]);
  const people = `/organizations/${id}/people`;
  const link = new URL(shown(await ann.submit(people, "invite", { email: "bob@example.com" })));
  const bob = await signIn("bob", link.pathname);
  await bob.post(link.pathname);
  expect(await inKit(bob, id)).toEqual([["tables", ["read", "write"]]]);
});

test("an organization that a company account makes gets them once", async () => {
  const contoso = { ...google, id: "company", organization: "Contoso", domains: ["example.com"] };
  const { signIn, tables, standard, server, given, world } = await start(contoso);
  await standard(tables, ["read"]);
  await signIn("ann");
  const [{ id } = { id: "" }] = (await server()).organizations;
  expect(await given(id)).toEqual(["read"]);
  await world.permit(tables, `organization:${id}`, []);
  await signIn("bob");
  expect(await given(id)).toBeUndefined();
});

describe("a product that is given to new organizations", () => {
  test("changes nothing for those there are, unless that is asked, and then once", async () => {
    const { olive, tables, standard, server, given, world } = await start(google);
    const [before, special] = [await organization(olive, "Old"), await organization(olive, "Own")];
    await world.permit(tables, `organization:${special}`, ["read"]);
    await standard(tables, ["read", "write"]);
    expect((await server()).projects.map(({ standard }) => standard)).toEqual([
      ...[undefined, ["read", "write"]],
    ]);
    expect([await given(before), await given(special)]).toEqual([undefined, ["read"]]);
    for (let time = 0; time < 2; time++) await standard(tables, ["read", "write"], true);
    expect([await given(before), await given(special)]).toEqual([["read", "write"], ["read"]]);
    const activity = async (id: string) =>
      (await olive.page(`/organizations/${id}/activity`)).split("Let everybody use Tables").length -
      1;
    expect([await activity(before), await activity(special)]).toEqual([1, 1]);
  });

  test("can be given with other scopes, and not any more, without taking it from anybody", async () => {
    const { olive, tables, standard, server, given } = await start(google);
    await standard(tables, ["read", "write"]);
    const first = await organization(olive, "First");
    await standard(tables, ["read"]);
    const second = await organization(olive, "Second");
    await standard(tables, []);
    const third = await organization(olive, "Third");
    expect([await given(first), await given(second), await given(third)]).toEqual([
      ...[["read", "write"], ["read"], undefined],
    ]);
    expect((await server()).projects.some((one) => "standard" in one)).toBe(false);
    await expect(standard(tables, [], true)).rejects.toThrow("one by one");
  });

  test("is one that agents use, and can be read in", async () => {
    const { world, tables, standard, server } = await start(google);
    const kit = (await server()).projects.find(({ kind }) => kind === "gateway");
    await expect(standard({ ...tables, id: kit?.id ?? "" }, ["read"])).rejects.toThrow("not use");
    await expect(standard(tables, ["write"])).rejects.toThrow("at least read");
    // It stays that when its address changes, and ends with the product.
    await standard(tables, ["read"]);
    const [url, scopes] = ["https://new.example.com", ["read", "write"]];
    const moved = { url, callback: `${url}/access/callback`, resource: `${url}/mcp`, scopes };
    await world.operate("update", { id: tables.id, name: "Tables", ...moved });
    expect((await server()).projects.map(({ standard }) => standard)).toContainEqual(["read"]);
    await world.operate("disconnect", { id: tables.id });
    await expect(standard(tables, ["read"])).rejects.toThrow("no such project");
  });
});
