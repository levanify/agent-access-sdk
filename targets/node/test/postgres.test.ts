import { randomUUID } from "node:crypto";
import { conformance } from "@agent-access/core/testing";
import pg from "pg";
import { expect, test, vi } from "vitest";
import { openPostgres, toPostgres } from "../src/postgres.ts";
import { needs } from "./support.ts";

const url = needs("TEST_DATABASE_URL", "Postgres");

if (url)
  conformance("Postgres", async () => {
    const admin = new pg.Client(url);
    await admin.connect();
    const names: string[] = [];
    async function newDatabase() {
      const name = `conformance_${randomUUID().replaceAll("-", "")}`;
      await admin.query(`CREATE DATABASE ${name}`);
      names.push(name);
      return Object.assign(new URL(url as string), { pathname: `/${name}` }).href;
    }
    const db = openPostgres(await newDatabase());
    const shared = await newDatabase();
    const empty: [ReturnType<typeof openPostgres>, ReturnType<typeof openPostgres>] = [
      openPostgres(shared),
      openPostgres(shared),
    ];
    const old = openPostgres(await newDatabase());
    return {
      db,
      empty,
      old,
      async close() {
        for (const open of [db, old, ...empty]) await open.close();
        for (const name of names) await admin.query(`DROP DATABASE ${name}`);
        await admin.end();
      },
    };
  });

test.runIf(url)("a connection lost in the middle of a query fails that query only", async () => {
  const db = openPostgres(url as string);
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
