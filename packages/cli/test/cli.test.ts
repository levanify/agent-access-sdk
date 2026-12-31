import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { type RunningServer, startServer } from "@agent-access/node/server";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  connectOperator,
  ensureOrganization,
  ensurePermits,
  ensureProject,
  type Operator,
  readSettings,
  SecretMissing,
  writeSettings,
} from "../src/index.ts";

const folder = mkdtempSync(join(tmpdir(), "agent-access-cli-"));
const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const ownerKey = "test-owner-key-test-owner";
let server: RunningServer;
let url: string;
let operator: Operator;

beforeAll(async () => {
  server = await startServer({
    config: {
      // As behind a proxy: people know it by another address than the one it is set up at.
      appOrigin: "http://access.localhost",
      ...{ masterKey: btoa("k".repeat(32)), ownerKey, signUp: "invited", credits: false },
      providers: [],
    },
    ...{ port: 0, trustProxy: false, dataDir: folder, databasePool: 1, showOwnerKey: false },
  });
  url = `http://localhost:${server.port}`;
  operator = connectOperator({ url, ownerKey });
});
afterAll(async () => {
  await server.close();
  rmSync(folder, { recursive: true });
});

/** As a script would, without a terminal. */
async function run(args: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", main, ...args], {
    env: {
      PATH: process.env.PATH,
      AGENT_ACCESS_URL: url,
      AGENT_ACCESS_OWNER_KEY: ownerKey,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let [out, err] = ["", ""];
  child.stdout.on("data", (text) => {
    out += text;
  });
  child.stderr.on("data", (text) => {
    err += text;
  });
  const code = await new Promise((done) => child.once("close", done));
  return { code, out, err };
}
const isAccepted = async (settings: { AGENT_ACCESS_ID: string; AGENT_ACCESS_SECRET: string }) => {
  const basic = btoa(`${settings.AGENT_ACCESS_ID}:${settings.AGENT_ACCESS_SECRET}`);
  const response = await fetch(`${url}/v1/describe`, {
    method: "POST",
    headers: { authorization: `Basic ${basic}` },
    body: '{"principals":[]}',
  });
  return response.ok;
};

test("says what is missing before anybody runs the server", async () => {
  const { code, err } = await run(["list"]);
  expect([code, err]).toEqual([1, expect.stringContaining("Sign in at http://access.localhost")]);
  await operator.call("begin", { name: "Olive", email: "olive@example.com" });
});

test("connects a product, keeps what else is in its file, and replaces its secret", async () => {
  const file = join(folder, "tables.env");
  writeFileSync(file, "ORIGIN=http://localhost:4500\nAGENT_ACCESS_ID=old\n", { mode: 0o644 });
  const made = await run(["connect", "tables", "--out", file]);
  expect(made.code, made.err).toBe(0);
  const first = readSettings(file);
  expect(first).toMatchObject({ AGENT_ACCESS_URL: "http://access.localhost" });
  expect(made.out).not.toContain(first?.AGENT_ACCESS_SECRET);
  expect(readFileSync(file, "utf8")).toMatch(/^ORIGIN=http:\/\/localhost:4500\nAGENT_ACCESS_URL=/);
  expect(readFileSync(file, "utf8")).not.toContain("ID=old");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  if (!first) throw new Error("nothing was written");
  expect(await isAccepted(first)).toBe(true);
  expect((await operator.call("server", {})).projects).toMatchObject([
    {
      name: "Tables",
      callback: "http://localhost:4500/access/callback",
      resource: "http://localhost:4500/mcp",
      scopes: ["read", "write"],
    },
  ]);

  const again = await run(["connect", "tables"]);
  expect([again.code, again.err]).toEqual([1, expect.stringContaining("new-secret")]);

  const unsure = await run(["new-secret", "tables", "--out", file]);
  expect([unsure.code, unsure.err]).toEqual([1, expect.stringContaining("--yes")]);
  expect(await isAccepted(first)).toBe(true);
  expect((await run(["new-secret", "Tables", "--out", file, "--yes"])).code).toBe(0);
  expect(await isAccepted(first)).toBe(false);
  expect(await isAccepted(readSettings(file) ?? first)).toBe(true);
});

test("connects an app of your own, moves it, and takes it off", async () => {
  const app = ["--name", "Our app", "--url", "https://app.example.com", "--scopes", "read"];
  const { out } = await run(["connect", ...app, "--agents", "https://app.example.com/v1"]);
  expect(out).toMatch(/AGENT_ACCESS_ID=project_\w+\nAGENT_ACCESS_SECRET=secret_\w+\n$/);
  const move = ["update", "our app", "--url", "https://new.example.com"];
  expect((await run(move)).err).toContain("have to connect again");
  expect((await run([...move, "--yes"])).code).toBe(0);
  const ours = async () =>
    (await operator.call("server", {})).projects.find(({ name }) => name === "Our app");
  expect(await ours()).toMatchObject({
    url: "https://new.example.com/",
    callback: "https://new.example.com/access/callback",
    resource: "https://new.example.com/v1",
    scopes: ["read"],
  });
  expect((await run(["list"])).out).toContain("agents: read at https://new.example.com/v1");
  expect((await run(["disconnect", "our app", "--yes"])).code).toBe(0);
  expect(await ours()).toBeUndefined();
});

test("lets an organization use a product through Kit, and ends it", async () => {
  const id = await ensureOrganization(operator, { name: "Acme" });
  expect((await run(["connect", "memory"])).code).toBe(0);
  const memory = (await operator.call("server", {})).projects.find(({ name }) => name === "Memory");
  expect(memory).toMatchObject({ kind: "personal", handle: "memory" });
  const permits = async () => (await operator.call("server", {})).permits;
  const principal = `organization:${id}`;

  const given = await run(["permit", "memory", "--to", "Acme", "--scopes", "read"]);
  expect(given.code, given.err).toBe(0);
  expect(await permits()).toEqual([{ project: memory?.id, principal, scopes: ["read"] }]);
  expect((await run(["permit", "memory", "--to", "Acmee", "--scopes", "read"])).err).toContain(
    "no organization called Acmee",
  );
  expect((await run(["permit", "memory", "--to", "Acme", "--scopes", "none"])).code).toBe(0);
  expect(await permits()).toEqual([]);

  const all = [{ project: memory?.id ?? "", scopes: ["write", "read"] as const }];
  for (let time = 0; time < 2; time++) await ensurePermits(operator, id, all);
  expect(await permits()).toEqual([{ project: memory?.id, principal, scopes: ["read", "write"] }]);
  await ensurePermits(operator, id, []);
  expect(await permits()).toEqual([]);
  expect((await run(["list"])).out).toContain("in Agent Kit: memory, personal");
  // As after an upgrade from 0.2, which had no handles.
  const db = new DatabaseSync(join(folder, "agent-access.db"));
  db.exec("UPDATE projects SET handle = NULL");
  db.close();
  expect((await run(["list"])).out).toContain("in Agent Kit: not permitted yet, personal");
});

test("gives a product to every new organization, and to those there are when it is told", async () => {
  expect((await run(["connect", "crm"])).code).toBe(0);
  const crm = (await operator.call("server", {})).projects.find(({ name }) => name === "CRM");
  const has = async (organization: string) =>
    (await operator.call("server", {})).permits?.find(
      (one) => one.project === crm?.id && one.principal === `organization:${organization}`,
    )?.scopes;
  const there = await ensureOrganization(operator, { name: "There already" });
  const given = await run(["standard", "crm", "--scopes", "read"]);
  expect([given.code, given.err]).toEqual([0, ""]);
  const next = await ensureOrganization(operator, { name: "Next" });
  expect([await has(there), await has(next)]).toEqual([undefined, ["read"]]);
  expect((await run(["list"])).out).toContain("every new organization: read");

  const all = await run(["standard", "crm", "--scopes", "read,write", "--existing"]);
  expect(all.out).toContain("each there is");
  expect([await has(there), await has(next)]).toEqual([["read", "write"], ["read"]]);
  expect((await run(["standard", "crm"])).err).toContain("--scopes read,write");
  expect((await run(["standard", "crm", "--scopes", "none"])).code).toBe(0);
  expect(await has(await ensureOrganization(operator, { name: "Later" }))).toBeUndefined();
  expect(await has(there)).toEqual(["read", "write"]);
});

test("explains what it cannot do", async () => {
  const says = async (args: string[], env?: Record<string, string>) => (await run(args, env)).err;
  expect(await says(["connect", "tabels"])).toContain("not a product of Agent Kit");
  expect(await says(["connect"])).toContain("Say what to connect");
  expect(await says(["connect", "office", "--scopes", "all"])).toContain('not "all"');
  expect(await says(["disconnect", "nobody"])).toContain("No project is called nobody");
  expect(await says(["fly"])).toContain("agent-access connect");
  expect(await says(["list"], { AGENT_ACCESS_OWNER_KEY: "" })).toContain("Set AGENT_ACCESS_OWNER");
  expect(await says(["list"], { AGENT_ACCESS_OWNER_KEY: "wrong" })).toContain("not the owner key");
  expect(await says(["list", "--server", "http://localhost:9"])).toContain("does not answer");
  // The key would be readable on the way.
  expect(await says(["list", "--server", "http://access.example.com"])).toContain("Use https://");
});

test("a setup can run again, and changes only what is different", async () => {
  const wanted = {
    ...{ name: "Boards", url: "http://localhost:4400", resource: "http://localhost:4400/mcp" },
    ...{ callback: "http://localhost:4400/access/callback", scopes: ["write", "read"] as const },
  };
  const input = { ...wanted, scopes: [...wanted.scopes] };
  const first = await ensureProject(operator, input);
  const { settings } = first;
  expect(first.did).toBe("connected");
  expect(await ensureProject(operator, input, { settings })).toEqual({ did: "nothing", settings });
  expect(await ensureProject(operator, { ...input, name: "Whiteboard" }, { settings })).toEqual({
    ...{ did: "updated", settings },
  });
  // Somebody else has the secret, so it is not replaced without asking.
  await expect(ensureProject(operator, input)).rejects.toThrow(SecretMissing);
  const spoiled = { ...settings, AGENT_ACCESS_SECRET: "secret_x" };
  await expect(ensureProject(operator, input, { settings: spoiled })).rejects.toThrow(
    SecretMissing,
  );
  expect(await isAccepted(settings)).toBe(true);
  const replaced = await ensureProject(operator, input, { replaceSecret: true });
  expect(replaced.did).toBe("replaced its secret");
  expect([await isAccepted(settings), await isAccepted(replaced.settings)]).toEqual([false, true]);

  // It moved, and only its handle says that it is the same one.
  const moved = { ...input, handle: "boards", url: "http://localhost:4401" };
  const there = {
    ...{ ...moved, resource: "http://localhost:4401/mcp" },
    callback: "http://localhost:4401/access/callback",
  };
  await expect(ensureProject(operator, there)).rejects.toThrow(SecretMissing);
  const again = await ensureProject(operator, there, { settings: replaced.settings });
  expect(again).toEqual({ did: "updated", settings: replaced.settings });

  const id = await ensureOrganization(operator, { name: "Harbour" });
  expect(await ensureOrganization(operator, { name: "Harbour" })).toBe(id);
  expect(await ensureOrganization(operator, { id, name: "Another name" })).toBe(id);
});

test("setups that run at the same moment connect a product once", async () => {
  const at = "http://localhost:4900";
  const input = {
    ...{ name: "Twice", url: at, callback: `${at}/access/callback`, resource: `${at}/mcp` },
    scopes: ["read" as const],
  };
  const all = await Promise.allSettled([1, 2, 3, 4].map(() => ensureProject(operator, input)));
  const made = all.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
  expect(made).toMatchObject([{ did: "connected" }]);
  for (const one of all)
    if (one.status === "rejected")
      expect(one.reason.message).toMatch(/connected already|has this MCP address/);
  const { projects } = await operator.call("server", {});
  const [known, ...more] = projects.filter(({ name }) => name === "Twice");
  expect(more).toEqual([]);

  // Whoever does not have the secret can still change it, as often as they like.
  const { settings } = made[0] ?? {};
  if (!known || !settings) throw new Error("nothing was connected");
  for (let time = 0; time < 2; time++) {
    await operator.call("update", { ...input, id: known.id, scopes: ["read", "write"] });
    await operator.call("standard", { project: known.id, scopes: ["read"] });
  }
  expect(await isAccepted(settings)).toBe(true);
  await operator.call("disconnect", { id: known.id });
});

test("reads settings as people write them", () => {
  const file = join(folder, "written.env");
  writeFileSync(
    file,
    "export AGENT_ACCESS_URL='http://a.localhost'\nAGENT_ACCESS_ID = one\r\nAGENT_ACCESS_SECRET=\"two\"",
  );
  const settings = readSettings(file);
  expect(settings).toEqual({
    ...{ AGENT_ACCESS_URL: "http://a.localhost", AGENT_ACCESS_ID: "one" },
    AGENT_ACCESS_SECRET: "two",
  });
  if (settings) writeSettings(file, settings);
  expect(readFileSync(file, "utf8").split("\n")).toHaveLength(4);
  writeFileSync(file, "AGENT_ACCESS_ID=one");
  expect(readSettings(file)).toBeNull();
});
