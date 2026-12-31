import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectOperator,
  ensureOrganization,
  ensureProject,
  KIT_GATEWAY,
  PRODUCTS,
  projectAt,
  readEnv,
  readServer,
  readSettings,
  settingsText,
  writeEnv,
  writeSettings,
} from "@agent-access/cli";
import { AccessError, type ConnectedProject } from "@agent-access/client";
import { afterAll, expect, test, vi } from "vitest";

const folder = mkdtempSync(join(tmpdir(), "agent-access-parts-"));
afterAll(() => rmSync(folder, { recursive: true }));

test("the owner key goes only where nobody can read it on the way", () => {
  expect(readServer(" https://access.example.com/server/projects ")).toBe(
    "https://access.example.com",
  );
  for (const local of ["http://localhost:4300", "http://access.localhost", "http://127.0.0.1:1"])
    expect(readServer(local)).toBe(local);
  expect(readServer("http://[::1]:4300")).toBe("http://[::1]:4300");
  for (const far of [
    "http://access.example.com",
    "http://localhost.example.com",
    "http://10.0.0.1",
  ])
    expect(() => readServer(far), far).toThrow("Use https://");
  for (const wrong of ["access.example.com", "ftp://access.example.com", "file:///etc", ""])
    expect(() => readServer(wrong), wrong).toThrow("full address");
});

test("a file of settings keeps what others wrote, and is closed to others", () => {
  const file = join(folder, "deep", "er", ".env");
  expect(readEnv(file)).toEqual({});
  writeEnv(file, { ONE: "1" });
  writeFileSync(file, "# mine\nexport ONE='1'\nTWO=a=b\nnot a setting\n");
  chmodSync(file, 0o644);
  expect(readEnv(file)).toEqual({ ONE: "1", TWO: "a=b" });
  writeEnv(file, { ONE: "new", THREE: "3" });
  expect(readFileSync(file, "utf8")).toBe("# mine\nTWO=a=b\nnot a setting\nONE=new\nTHREE=3\n");
  expect(readEnv(file)).toEqual({ ONE: "new", TWO: "a=b", THREE: "3" });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const settings = { AGENT_ACCESS_URL: "u", AGENT_ACCESS_ID: "i", AGENT_ACCESS_SECRET: "s" };
  const fresh = join(folder, "fresh.env");
  writeSettings(fresh, settings);
  expect(readSettings(fresh)).toEqual(settings);
  const more = { ...settings, OWNER: "no" };
  expect(settingsText(more)).toBe("AGENT_ACCESS_URL=u\nAGENT_ACCESS_ID=i\nAGENT_ACCESS_SECRET=s");
});

test("a project is found by where agents reach it, and then by its page", () => {
  const project = (id: string, url: string, resource: string | null): ConnectedProject => ({
    ...{
      id,
      name: id,
      url,
      resource,
      callback: `${url}callback`,
      scopes: [],
      kind: "work",
    },
  });
  const all = [
    project("a", "https://a.example/", "https://a.example/mcp"),
    project("b", "https://b.example/", null),
    project("c", "https://c.example/", "https://b.example/mcp"),
  ];
  const at = (url: string, resource: string | null) => projectAt(all, { url, resource })?.id;
  expect(at("https://b.example", "https://b.example/mcp")).toBe("c");
  // A project without agents is not every other project without agents.
  expect(at("https://a.example", null)).toBe("a");
  expect(at("https://b.example", null)).toBe("b");
  expect(at("https://d.example", null)).toBeUndefined();
});

test("the products of Agent Kit can all be connected to one server", () => {
  const all = { kit: KIT_GATEWAY, ...PRODUCTS };
  for (const [handle, { url, scopes }] of Object.entries(all)) {
    expect(handle).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(readServer(url)).toBe(url);
    expect(scopes).toContain("read");
  }
  expect(new Set(Object.values(all).map(({ url }) => new URL(url).port)).size).toBe(
    Object.keys(all).length,
  );
  const kinds = Object.entries(all).filter(([, { kind }]) => kind !== "work");
  expect(kinds.map(([handle, { kind }]) => [handle, kind])).toEqual([
    ["kit", "gateway"],
    ["memory", "personal"],
  ]);
});

test("an operator and a fetch may give their answer without a promise", async () => {
  const organizations = { organizations: [{ id: "org_1", name: "Acme" }] };
  const direct = { address: "https://access.example.com", call: () => organizations };
  expect(await ensureOrganization(direct as never, { name: "Acme" })).toBe("org_1");
  const operator = connectOperator({
    ...{ url: "https://access.example.com", ownerKey: "key" },
    fetch: (() => Response.json(organizations)) as never,
  });
  expect(await operator.call("server", {})).toEqual(organizations);
});

test("an operator uses the key that it is given last, and says the code of every refusal", async () => {
  const keys: (string | null)[] = [];
  const to = {
    ...{ url: "https://access.example.com", ownerKey: "first" },
    fetch: async (_: unknown, init?: RequestInit) => {
      keys.push(new Headers(init?.headers).get("authorization"));
      return Response.json({ error: { code: "conflict" } }, { status: 409 });
    },
  };
  const operator = connectOperator(to);
  await expect(operator.call("server", {})).rejects.toMatchObject({
    code: "conflict",
    message: "",
  });
  to.ownerKey = "second";
  await expect(operator.call("server", {})).rejects.toThrow(AccessError);
  expect(keys).toEqual(["Bearer first", "Bearer second"]);
});

test("an odd answer about a secret is no refusal of Agent Access", async () => {
  const wanted = {
    ...{ name: "Notes", kind: "work" as const, url: "https://notes.example.com", scopes: [] },
    ...{ callback: "https://notes.example.com/access/callback", resource: null },
  };
  const project = { ...wanted, id: "project_1" };
  const call = async () => ({ url: "https://access.example.com", projects: [project] });
  const operator = { address: "https://access.example.com", call } as never;
  const settings = {
    ...{ AGENT_ACCESS_URL: "https://access.example.com", AGENT_ACCESS_ID: "project_1" },
    AGENT_ACCESS_SECRET: "s",
  };
  const answer = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 500 }));
  const failure: unknown = await ensureProject(operator, wanted, { settings }).catch((why) => why);
  answer.mockRestore();
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(AccessError);
  expect(failure).toMatchObject({
    message: "Agent Access answered 500 when it was asked about a secret.",
  });
});
