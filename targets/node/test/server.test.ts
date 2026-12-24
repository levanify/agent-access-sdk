import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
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

test("production does not start half configured, and says what to set", async () => {
  const server = await run(await freePort(), { NODE_ENV: "production" });
  const [code] = await server.exited;
  expect(code).toBe(1);
  expect(server.output()).toContain("Set APP_ORIGIN");
});
