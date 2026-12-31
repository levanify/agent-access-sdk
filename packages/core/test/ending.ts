/** What takes a right away: it is gone when we say so, whatever fails or changes in the same moment. */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Sql } from "../src/index.ts";
import {
  Browser,
  interruptible,
  join,
  location,
  organization,
  type Project,
  World,
} from "./support.ts";

const _PASSWORD = "a long password";

export function ending(database: () => Sql) {
  describe("what is taken away", () => {
    let world: World;
    let olive: Browser;
    let acme: string;
    let _boards: Project;
    let gap: ReturnType<typeof interruptible>;
    const fails = () => Promise.reject(new Error("The database is away"));

    beforeAll(async () => {
      gap = interruptible(database());
      world = await World.start({}, gap.db);
      olive = await world.operator();
      acme = await organization(olive, "Ending");
      _boards = await world.project("Endings");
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
  });
}
