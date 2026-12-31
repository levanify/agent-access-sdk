import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "@agent-access/core";
import { startServer } from "@agent-access/node/server";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const OWNER_KEY = "o".repeat(48);
const config = readConfig(
  {
    APP_ORIGIN: "http://localhost:8788",
    MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
    OWNER_KEY,
  },
  { production: false },
);

test.each([
  ["1", 1],
  ["", 0],
])(
  "a server that a program starts writes what products ask, with AGENT_ACCESS_AUDIT=%s: %i line",
  async (value, lines) => {
    vi.stubEnv("AGENT_ACCESS_AUDIT", value);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const dataDir = await mkdtemp(join(tmpdir(), "agent-access-audit-"));
    // Settings that a program made itself, without a word about this.
    const settings = { config, dataDir, port: 0, trustProxy: false, databasePool: 5 };
    const server = await startServer({ ...settings, showOwnerKey: false });
    const ask = (path: string, authorization: string, body: unknown) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: "POST",
        headers: { authorization },
        body: JSON.stringify(body),
      });
    // Somebody has to run the server before a product is connected.
    await fetch(`http://127.0.0.1:${server.port}/signin`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: config.appOrigin },
      body: new URLSearchParams({
        ...{ with: "owner-key", key: OWNER_KEY, name: "Olive", email: "olive@example.com" },
      }),
    });
    const connected = await ask("/v1/operator/connect", `Bearer ${OWNER_KEY}`, {
      ...{ name: "Notes", kind: "work", url: "https://notes.example.com", scopes: [] },
      ...{ callback: "https://notes.example.com/access/callback", resource: null },
    });
    const { id, secret } = (await connected.json()) as { id: string; secret: string };
    const asked = await ask("/v1/describe", `Basic ${btoa(`${id}:${secret}`)}`, { principals: [] });
    expect(asked.status).toBe(200);
    await server.close();
    await rm(dataDir, { recursive: true });
    const written = log.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown);
    expect(written).toHaveLength(lines);
    for (const line of written)
      expect(line).toMatchObject({ event: "access", operation: "describe" });
  },
);
