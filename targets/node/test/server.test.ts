import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const folder = await mkdtemp(join(tmpdir(), "agent-access-server-"));
afterAll(() => rm(folder, { recursive: true }));
beforeAll(() => {
  execFileSync("pnpm", ["run", "build"], { cwd, stdio: "pipe" });
}, 60_000);

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** The server as it is built, in a process of its own. */
async function run(port: number, env: Record<string, string> = {}) {
  const running = spawn(process.execPath, ["dist/main.js"], {
    cwd,
    env: { DATA_DIR: folder, PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [running.stdout, running.stderr])
    stream.on("data", (chunk) => {
      output += chunk;
    });
  const exited = once(running, "exit");
  return {
    origin: `http://localhost:${port}`,
    output: () => output,
    exited,
    async stop() {
      running.kill("SIGTERM");
      const [code] = await exited;
      return code as number | null;
    },
  };
}

test("starts with nothing set, keeps its keys and people, and stops cleanly", async () => {
  const port = await freePort();
  const first = await run(port);
  await vi.waitFor(
    async () => expect((await fetch(`${first.origin}/healthz`)).ok).toBe(true),
    15_000,
  );
  const key = /owner key:\s+(\w{48})/.exec(first.output())?.[1] ?? "";
  const signIn = (origin: string) =>
    fetch(`${origin}/signin`, {
      method: "POST",
      redirect: "manual",
      headers: { origin },
      body: new URLSearchParams({
        ...{ with: "owner-key", key, name: "Olive", email: "olive@example.com" },
      }),
    });
  const answer = await signIn(first.origin);
  expect(answer.status).toBe(303);
  const cookie = answer.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  expect(await first.stop()).toBe(0);
  expect((await stat(join(folder, "keys.json"))).mode & 0o777).toBe(0o600);
  expect((await stat(join(folder, "agent-access.db"))).mode & 0o777).toBe(0o600);

  const second = await run(port);
  await vi.waitFor(
    async () => expect((await fetch(`${second.origin}/healthz`)).ok).toBe(true),
    15_000,
  );
  expect(await (await fetch(second.origin, { headers: { cookie } })).text()).toContain(
    "Hello, Olive",
  );
  expect(await second.stop()).toBe(0);
  expect(JSON.parse(await readFile(join(folder, "keys.json"), "utf8"))).toHaveProperty(
    "MASTER_KEY",
  );
}, 60_000);

const OWNER_KEY = "given-owner-key-given-owner-key";
const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
test.each([
  ["only OWNER_KEY", { OWNER_KEY }, false],
  ["both keys", { OWNER_KEY, MASTER_KEY }, false],
  ["only MASTER_KEY", { MASTER_KEY }, true],
  ["an empty OWNER_KEY", { OWNER_KEY: "" }, true],
])(
  "with %s given, it prints an owner key only when it made that itself",
  async (_, env, made) => {
    const home = await mkdtemp(join(folder, "keys-"));
    const server = await run(await freePort(), { DATA_DIR: home, ...env });
    await vi.waitFor(() => expect(server.output()).toContain(`${server.origin}/signin`), 15_000);
    expect(await server.stop()).toBe(0);
    const output = server.output();
    for (const given of Object.values(env).filter(Boolean)) expect(output).not.toContain(given);
    const printed = /owner key:\s+(\S+)/.exec(output)?.[1];
    if (!made) return expect(printed).toBeUndefined();
    const keys = JSON.parse(await readFile(join(home, "keys.json"), "utf8")) as {
      OWNER_KEY: string;
    };
    expect(printed).toBe(keys.OWNER_KEY);
  },
  60_000,
);

test.each([
  ["headers", "POST /signin HTTP/1.1\r\nHost: localhost\r\nContent-"],
  ["body", "POST /oauth2/token HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\ngrant"],
])(
  "stops in time when somebody has sent half of the %s and nothing more",
  async (_, half) => {
    const port = await freePort();
    const server = await run(port, { DATA_DIR: await mkdtemp(join(folder, "half-")) });
    const healthy = async () => expect((await fetch(`${server.origin}/healthz`)).ok).toBe(true);
    await vi.waitFor(healthy, 15_000);
    const socket = connect(port, "localhost").on("error", () => {});
    await once(socket, "connect");
    socket.write(half);
    // An answer to what came later: the half was read.
    await healthy();
    const start = Date.now();
    expect(await server.stop()).toBe(0);
    expect(Date.now() - start).toBeLessThan(15_000);
    socket.destroy();
  },
  60_000,
);

test("production does not start half configured, and says what to set", async () => {
  const server = await run(await freePort(), { NODE_ENV: "production" });
  const [code] = await server.exited;
  expect(code).toBe(1);
  expect(server.output()).toContain("Set APP_ORIGIN");
});
