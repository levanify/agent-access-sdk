import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conformance } from "@agent-access/core/testing";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { openPostgres, toPostgres } from "../src/postgres.ts";
import { startServer } from "../src/server.ts";
import { readSettings } from "../src/settings.ts";
import { startPooler } from "./pooler.ts";
import { needs } from "./support.ts";

const url = needs("TEST_DATABASE_URL", "Postgres");

/**
 * A login as a hosted product gets it: it owns its databases and nothing more. The one in `url` may do
 * everything, so what only works for that one would go unnoticed.
 */
async function ordinary() {
  const admin = new pg.Client(url);
  await admin.connect();
  const login = `access_${randomUUID().replaceAll("-", "")}`;
  await admin.query(
    `CREATE ROLE ${login} LOGIN PASSWORD 'test' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION`,
  );
  const names: string[] = [];
  return {
    login,
    async database() {
      const name = `${login}_${names.length}`;
      await admin.query(`CREATE DATABASE ${name} OWNER ${login}`);
      names.push(name);
      return Object.assign(new URL(url as string), {
        ...{ pathname: `/${name}`, username: login, password: "test" },
      }).href;
    },
    async remove() {
      for (const name of names) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.query(`DROP ROLE ${login}`);
      await admin.end();
    },
  };
}
const POOL = 5;

for (const pooled of url ? [false, true] : [])
  conformance(`Postgres with an ordinary login${pooled ? ", through a pooler" : ""}`, async () => {
    const own = await ordinary();
    const poolers: Awaited<ReturnType<typeof startPooler>>[] = [];
    const address = async () => {
      const direct = await own.database();
      if (!pooled) return direct;
      const pooler = await startPooler(direct, 3);
      poolers.push(pooler);
      return pooler.url;
    };
    const [used, shared, before] = [await address(), await address(), await address()];
    const [db, old] = [openPostgres(used, POOL), openPostgres(before, POOL)];
    const [one, two] = [openPostgres(shared, POOL), openPostgres(shared, POOL)];
    return {
      ...{ db, empty: [one, two], old },
      async close() {
        for (const open of [db, one, two, old]) await open.close();
        for (const pooler of poolers) await pooler.close();
        await own.remove();
        expect(poolers.flatMap(({ refused }) => refused)).toEqual([]);
      },
    };
  });

describe.runIf(url)("a server", () => {
  let own: Awaited<ReturnType<typeof ordinary>>;
  let folder: string;
  beforeAll(async () => {
    own = await ordinary();
    folder = await mkdtemp(join(tmpdir(), "agent-access-copies-"));
  });
  afterAll(async () => {
    await own.remove();
    await rm(folder, { recursive: true });
  });

  test("starts as many copies at one moment, and none opens more connections than it may", async () => {
    const databaseUrl = await own.database();
    const settings = readSettings({
      DATA_DIR: folder,
      DATABASE_URL: databaseUrl,
      DATABASE_POOL: "2",
    });
    const copies = await Promise.all(
      Array.from({ length: 8 }, () => startServer({ ...settings, port: 0 })),
    );
    const ask = (path: string, port: number) =>
      fetch(`http://localhost:${port}${path}`, { headers: { connection: "close" } });
    const many = copies.flatMap(({ port }) => Array.from({ length: 10 }, () => port));
    const answers = await Promise.all(many.map((port) => ask("/readyz", port)));
    expect(answers.every(({ ok }) => ok)).toBe(true);
    const db = openPostgres(databaseUrl, 1);
    const [open] = await db.batch([
      { sql: "SELECT COUNT(*) AS n FROM pg_stat_activity WHERE usename = current_user" },
    ]);
    // Those of the copies, and this one.
    expect(open?.rows[0]?.n).toBeLessThanOrEqual(8 * 2 + 1);
    await db.close();
    for (const copy of copies) await copy.close();
  });

  test("ends a statement that takes too long", async () => {
    const databaseUrl = await own.database();
    const db = openPostgres(databaseUrl, 1);
    const [limit] = await db.batch([{ sql: "SELECT current_setting('statement_timeout') AS is" }]);
    expect(limit?.rows).toEqual([{ is: "30s" }]);
    await db.close();
  });
});

test.runIf(url)("a connection lost in the middle of a query fails that query only", async () => {
  const db = openPostgres(url as string, POOL);
  const admin = new pg.Client(url);
  await admin.connect();
  const slow = expect(db.batch([{ sql: "SELECT pg_sleep(20)" }])).rejects.toThrow();
  await vi.waitFor(async () => {
    const killed = await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE query LIKE 'SELECT pg_sleep%' AND state = 'active'`,
    );
    expect(killed.rowCount).toBe(1);
  });
  await slow;
  // An 'error' event nobody listens to would end the process here, and the run with it.
  const [result] = await db.batch([{ sql: "SELECT 1 AS up" }]);
  expect(result?.rows).toEqual([{ up: 1 }]);
  await admin.end();
  await db.close();
});

test("question marks inside quotes are not parameters", () => {
  expect(
    toPostgres({
      sql: `SELECT '?', 'it''s ?', "odd?" FROM t WHERE a = ? AND b = ? AND c = ? AND d > ?`,
      params: ["x", null, 3, 1.5],
    }),
  ).toEqual({
    text: `SELECT '?', 'it''s ?', "odd?" FROM t WHERE a = $1::text AND b = NULL AND c = $2::bigint AND d > $3::double precision`,
    values: ["x", 3, 1.5],
  });
  expect(() => toPostgres({ sql: "SELECT ?", params: [] })).toThrow(/More \?/);
  expect(() => toPostgres({ sql: "SELECT 1", params: [1] })).toThrow(/More parameters/);
});
