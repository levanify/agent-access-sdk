/** A database that version 0.2.3 made, opened by this one. Part of `conformance.ts`. */
import type { Scope } from "@agent-access/client";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { MIGRATIONS } from "../src/db/schema.ts";
import { hashToken } from "../src/ids.ts";
import { migrate, type Sql, type SqlValue } from "../src/index.ts";
import released from "./fixtures/0.2.3.json" with { type: "json" };
import { agentTokens, Browser, signInTo, World } from "./support.ts";

/** How many steps that version had. Servers have run them. */
const STEPS = 2;
/** How many the last release had. */
const RELEASED = 3;
const { acme, agents, projects } = released;

export function upgrade(open: () => Sql) {
  describe("a server of version 0.2.3", () => {
    let world: World;
    let mia: Browser;
    beforeAll(async () => {
      // Its tokens are still good then.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(released.at) });
      const db = open();
      await migrate(db, MIGRATIONS.slice(0, STEPS));
      const tables: Record<string, Record<string, SqlValue>[]> = released.rows;
      await db.batch(
        Object.entries(tables).flatMap(([table, rows]) =>
          rows.map((row) => ({
            sql: `INSERT INTO ${table} (${Object.keys(row).join()})
                  VALUES (${Object.keys(row).fill("?").join()})`,
            params: Object.values(row),
          })),
        ),
      );
      world = await World.start({}, db, new Date(released.at));
      mia = new Browser(world);
      for (const [name, value] of Object.entries(released.cookies)) mia.cookies.set(name, value);
    });
    afterAll(() => void vi.useRealTimers());

    const inKit = async (token: string) =>
      (await world.call(projects.kit, "products", { token })).map(
        ({ handle, scopes, personal }) => [handle, scopes, personal] as const,
      );
    const refreshed = ({ client, refresh_token }: { client: string; refresh_token: string }) =>
      agentTokens(world, client, {
        ...{ grant_type: "refresh_token", refresh_token },
        ...(client === agents.direct.client && { resource: projects.boards.resource }),
      });

    test("goes on with its people, products, agents and keys", async () => {
      expect((await signInTo(mia, projects.boards)).claims.sub).toBe(released.miaId);
      const { boards } = projects;
      for (const token of [agents.direct.access_token, released.key])
        expect(await world.call(boards, "agent", { token })).toMatchObject({
          ...{ organization: acme, person: { id: released.miaId } },
        });
      const { access_token: token } = await refreshed(agents.direct);
      expect((await world.call(boards, "agent", { token })).scopes).toEqual(["read", "write"]);
      expect((await world.fetch(new URL(released.invitation).pathname)).status).toBe(200);
    });

    test("lets nobody use a product through Kit until the operator permits it", async () => {
      expect(await inKit(agents.everything.access_token)).toEqual([]);
      await expect(world.call(projects.boards, "agent", { token: released.pass })).rejects.toThrow(
        "not_found",
      );
    });

    test("has the same products in Kit once they are permitted, and what is personal stays so", async () => {
      const [read, write]: Scope[] = ["read", "write"];
      const { boards, sites, memory, harness, kit } = projects;
      for (const each of [boards, sites, memory]) await world.permit(each, `organization:${acme}`);
      const work = [
        ["boards", [read, write], false],
        ["sites", [read, write], false],
      ];
      expect(await inKit(agents.work.access_token)).toEqual(work);
      expect((await inKit(agents.everything.access_token)).sort()).toEqual(
        [...work, ["memory", [read, write], true]].sort(),
      );
      expect(await inKit(agents.one.access_token)).toEqual([["boards", [read], false]]);
      const { access_token } = await refreshed(agents.work);
      expect(await inKit(access_token)).toEqual(work);
      const pass = await world.call(harness, "pass", {
        ...{ person: released.miaId, resource: kit.resource },
      });
      expect(await inKit(pass.token)).toEqual([["boards", [read], false]]);
    });
  });

  test("the steps that servers have run are never edited", async () => {
    // Append a step instead. After a release, add its steps here.
    expect(await hashToken(JSON.stringify(MIGRATIONS.slice(0, RELEASED)))).toBe(
      "f982d13f4e5e343d9a8bdb527ada590f15e8652efe861e88e963980c1a61bf06",
    );
  });
}
