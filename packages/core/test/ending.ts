/** What takes a right away: it is gone when we say so, whatever fails or changes in the same moment. */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { all, sql } from "../src/db/sql.ts";
import type { Sql } from "../src/index.ts";
import {
  Browser,
  connectAgent,
  idOf,
  interruptible,
  join,
  location,
  organization,
  type Project,
  registerAgent,
  World,
} from "./support.ts";

const PASSWORD = "a long password";

export function ending(database: () => Sql) {
  describe("what is taken away", () => {
    let world: World;
    let olive: Browser;
    let acme: string;
    let boards: Project;
    let gap: ReturnType<typeof interruptible>;
    const fails = () => Promise.reject(new Error("The database is away"));

    beforeAll(async () => {
      gap = interruptible(database());
      world = await World.start({}, gap.db);
      olive = await world.operator();
      acme = await organization(olive, "Ending");
      boards = await world.project("Endings");
    }, 60_000);
    afterEach(() => {
      vi.restoreAllMocks();
      gap.before("nothing asks for this", fails);
    });

    let count = 0;
    const newcomer = (role = "member", into = acme) => {
      const name = `Eva${++count}`;
      return join(olive, into, { name, email: `${name.toLowerCase()}@example.com`, role });
    };
    const copyOf = (browser: Browser) => {
      const copy = new Browser(world);
      for (const [name, value] of browser.cookies) copy.cookies.set(name, value);
      return copy;
    };
    const isSignedIn = async (browser: Browser) => (await browser.send("/account")).status === 200;

    describe("signing out while the database fails", () => {
      for (const at of ["DELETE FROM auth_session", "FROM auth_session"])
        test(`does not claim to have worked, and works later: ${at}`, async () => {
          const eva = await newcomer();
          const copy = copyOf(eva);
          const token = [...eva.cookies.values()].join().split(".")[0] ?? "none";
          const log = vi.spyOn(console, "error").mockImplementation(() => {});
          gap.before(at, fails);
          // Whatever is asked first after that does not work either.
          const answer = await eva.post("/signout");
          expect(gap.happened()).toBe(true);
          if (answer.status !== 303) {
            expect(answer.status).toBe(503);
            expect(await answer.text()).toContain("may still be valid");
          }
          expect(eva.cookies.size).toBe(0);
          expect(JSON.stringify(log.mock.calls)).not.toContain(token);
          // Never both: a page that says it worked, and a session that goes on.
          expect(answer.status === 303 && (await isSignedIn(copy))).toBe(false);
          await Promise.all(world.deferred);
          expect(await isSignedIn(copy)).toBe(false);
        });

      test("and stays away for longer", async () => {
        const eva = await newcomer();
        const copy = copyOf(eva);
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const { batch } = world.ports.db;
        world.ports.db.batch = fails;
        try {
          expect((await eva.post("/signout")).status).toBe(503);
          expect(eva.cookies.size).toBe(0);
          // The first try after the answer fails too.
          await new Promise((resolve) => setTimeout(resolve, 500));
        } finally {
          world.ports.db.batch = batch;
        }
        await Promise.all(world.deferred);
        expect(await isSignedIn(copy)).toBe(false);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("could not be ended"));
      }, 30_000);

      test("and does when it works", async () => {
        const eva = await newcomer();
        const copy = copyOf(eva);
        expect(location(await eva.post("/signout"))).toBe(`${world.config.appOrigin}/signin`);
        expect(await isSignedIn(copy)).toBe(false);
      });
    });

    describe("the last admin", () => {
      const admins = async (id: string) =>
        (
          await all<{ person_id: string }>(
            world.ports.db,
            sql`SELECT person_id FROM memberships WHERE organization_id = ${id} AND role = 'admin'`,
          )
        ).length;
      const two = async () => {
        const id = await organization(olive, `Two ${++count}`);
        const [ada, ben] = [await newcomer("admin", id), await newcomer("admin", id)];
        const people = `/organizations/${id}/people`;
        const leaves = async (who: Browser) =>
          who.post(people, { do: "remove", person: await idOf(who, boards) });
        expect((await leaves(olive)).status).toBe(303);
        const removed = async () =>
          olive.post("/server/people", { do: "remove", person: await idOf(ada, boards) });
        await idOf(ben, boards);
        return { id, leaves: () => leaves(ben), removed };
      };

      test("is replaced when the other one leaves just before", async () => {
        const { id, leaves, removed } = await two();
        gap.before("DELETE FROM auth_user WHERE id", async () => {
          expect((await leaves()).status).toBe(303);
        });
        expect((await removed()).status).toBe(303);
        expect(gap.happened()).toBe(true);
        expect(await admins(id)).toBe(1);
      });

      test("is replaced when both go at the same time", async () => {
        for (let round = 0; round < 5; round++) {
          const { id, leaves, removed } = await two();
          await Promise.all([leaves(), removed()]);
          expect(await admins(id)).toBeGreaterThanOrEqual(1);
        }
      }, 60_000);
    });

    test("an app that is allowed anew while it is removed is not called removed", async () => {
      const eva = await newcomer();
      const client = await registerAgent(world, { client_name: "Again" });
      await connectAgent(eva, boards, acme, ["read"], client);
      const id = /name="id" value="(con_\w+)"/.exec(await eva.page("/agents"))?.[1] ?? "";
      gap.before("DELETE FROM connections WHERE id", async () => {
        await connectAgent(eva, boards, acme, ["read", "write"], client);
      });
      const answer = await eva.post("/agents", { do: "remove", id });
      expect(gap.happened()).toBe(true);
      expect(answer.status).toBe(409);
      expect(await eva.page("/agents")).toContain("Again");
    });

    test("a group, or a place in it, is taken away and listed once", async () => {
      const groups = `/organizations/${acme}/groups`;
      const person = await idOf(await newcomer(), boards);
      const made = await olive.post(groups, { do: "create", name: "Passing" });
      const id = /grp_\w+/.exec(location(made) + (await olive.page(groups)))?.[0] ?? "";
      await olive.submit(groups, "put-in", { group: id, person });
      const twice = async (action: string, text: string) => {
        const form = { do: action, group: id, person };
        gap.before(text, async () => {
          expect((await olive.post(groups, form)).status).toBe(303);
        });
        expect((await olive.post(groups, form)).status).toBe(409);
        expect(gap.happened()).toBe(true);
      };
      await twice("take-out", "DELETE FROM group_members WHERE group_id = ? AND person_id");
      await twice("delete", "DELETE FROM people_groups");
      const rows = await all<{ action: string }>(
        world.ports.db,
        sql`SELECT action FROM activity WHERE organization_id = ${acme}
            AND action IN ('group.left', 'group.removed') ORDER BY action`,
      );
      expect(rows.map(({ action }) => action)).toEqual(["group.left", "group.removed"]);
    });

    test("a new password and the end of all sessions are saved together, or neither is", async () => {
      const eva = await newcomer();
      const copy = copyOf(eva);
      vi.spyOn(console, "error").mockImplementation(() => {});
      gap.before("DELETE FROM auth_session WHERE user_id", fails);
      const change = { do: "password", current: PASSWORD, password: "another long one" };
      expect((await eva.post("/account", change)).status).toBe(500);
      expect(gap.happened()).toBe(true);
      expect((await eva.post("/account", change)).status).toBe(303);
      expect(await isSignedIn(copy)).toBe(false);
    });
  });
}
