/** What a program that brings its own database, mail and network can rely on. */
import { GuardFailed, migrate, PLACES, type Sql } from "@agent-access/core";
import { expect, test } from "vitest";
import { OWNER_KEY, World } from "./support.ts";

const connect = (world: World) =>
  world.fetch("/v1/operator/connect", {
    method: "POST",
    headers: { authorization: `Bearer ${OWNER_KEY}` },
    body: JSON.stringify({
      ...{ name: "Notes", kind: "work", url: "https://notes.example.com", scopes: ["read"] },
      ...{ callback: "https://notes.example.com/access/callback", resource: null },
    }),
  });

test("a driver may say why its guard failed, and the answer is still that somebody was faster", async () => {
  const cause = new Error("ORA-02290");
  const why = new GuardFailed("check constraint violated", { cause });
  expect(why).toBeInstanceOf(Error);
  expect(why).toMatchObject({ name: "GuardFailed", message: "check constraint violated", cause });
  for (const failure of [why, new GuardFailed()]) {
    const world = await World.start();
    await world.operator();
    const { batch } = world.ports.db;
    world.ports.db = {
      dialect: "sqlite",
      batch: async (statements) => {
        if (statements.some(({ sql }) => sql.includes("INTO guards"))) throw failure;
        return batch(statements);
      },
    };
    const answer = await connect(world);
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("Somebody changed the projects just now. Try again.");
  }
});

test("a guard that fails while a database is brought up to date comes back as it was", async () => {
  const failure = new GuardFailed("mine");
  await expect(migrate({ dialect: "sqlite", batch: () => Promise.reject(failure) })).rejects.toBe(
    failure,
  );
});

test("a program can answer the addresses for machines by itself", async () => {
  const { ports, config } = await World.start();
  const ask = (path: string, method = "GET") =>
    PLACES[path]?.({ ports, config }, new Request(new URL(path, config.appOrigin), { method }));
  expect(ask("/healthz")).toBeInstanceOf(Promise);
  expect(await (await ask("/healthz"))?.json()).toEqual({ ok: true });
  expect((await ask("/readyz"))?.status).toBe(200);
  expect((await ask("/payments/stripe", "POST"))?.status).toBe(404);
  ports.db = { dialect: "sqlite", batch: () => Promise.reject(new Error("gone")) };
  expect((await ask("/readyz"))?.status).toBe(503);
});

test("a database that gives its rows and no promise works", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const real = new DatabaseSync(":memory:");
  const batch = (statements: { sql: string; params?: unknown[] }[]) =>
    statements.map(({ sql, params = [] }) => ({
      rows: real.prepare(sql).all(...(params as string[])),
      changes: Number(real.prepare("SELECT changes() AS n").get()?.n),
    }));
  const world = await World.start({}, { dialect: "sqlite", batch } as unknown as Sql);
  await world.operator();
  expect((await connect(world)).status).toBe(200);
});
