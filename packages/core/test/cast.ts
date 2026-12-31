/**
 * A server where everybody and everything is there once: for tests that go through a whole table of
 * operations, forms or states. Making it takes a second, so `reset` brings it back between two rows.
 */
import { all, sql } from "../src/db/sql.ts";
import type { Sql, SqlValue } from "../src/index.ts";
import {
  Browser,
  connectAgent,
  idOf,
  join,
  organization,
  type Project,
  shown,
  World,
} from "./support.ts";

export type Rows = Record<string, Record<string, SqlValue>[]>;
/** Everything that is stored. */
export async function stored(db: Sql, without: readonly string[] = []): Promise<Rows> {
  const tables = await all<{ name: string }>(
    db,
    sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
  );
  const rows: Rows = {};
  for (const { name } of tables)
    if (!without.includes(name)) rows[name] = await all(db, { sql: `SELECT * FROM ${name}` });
  return rows;
}
async function restore(db: Sql, rows: Rows) {
  await db.batch(
    Object.entries(rows).flatMap(([table, list]) => [
      { sql: `DELETE FROM ${table}` },
      ...list.map((row) => ({
        sql: `INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).fill("?").join()})`,
        params: Object.values(row),
      })),
    ]),
  );
}

export const PACK = { credits: 1000, price: 1050, currency: "usd" };
const payments = { secretKey: "sk_test", webhookSecret: "whsec_test", packs: [PACK] };

/** `prepare` sees the server before anybody does anything there. */
export async function cast(prepare: (world: World) => void = () => {}) {
  const world = await World.start({ payments });
  prepare(world);
  const { db } = world.ports;
  /** Runs the server, and is an admin of both organizations because she made them. */
  const olive = await world.operator();
  const acme = await organization(olive, "Acme");
  const elsewhere = await organization(olive, "Elsewhere");
  const ada = await join(olive, acme, { name: "Ada", email: "ada@example.com", role: "admin" });
  const mia = await join(olive, acme, { name: "Mia", email: "mia@example.com" });
  const noa = await join(olive, acme, { name: "Noa", email: "noa@example.com" });
  /** An admin, but not here. */
  const eve = await join(olive, elsewhere, {
    name: "Eve",
    email: "eve@example.com",
    role: "admin",
  });

  const projects = {
    boards: await world.project("Boards"),
    sites: await world.project("Sites"),
    harness: await world.project("Harness"),
    kit: await world.gateway(),
  };
  const { boards, harness, kit } = projects;
  const ids = {
    olive: await idOf(olive, boards),
    mia: await idOf(mia, boards),
    noa: await idOf(noa, boards),
    ada: await idOf(ada, boards),
    eve: await idOf(eve, boards),
  };
  const newGroup = async (admin: Browser, inside: string, name: string) => {
    const page = await admin.submit(`/organizations/${inside}/groups`, "create", { name });
    return /name="group" value="(grp_\w+)"/.exec(page)?.[1] ?? "";
  };
  const group = await newGroup(ada, acme, "Design");
  await ada.submit(`/organizations/${acme}/groups`, "put-in", { group, person: ids.mia });
  await olive.submit("/server/organizations", "credits", {
    ...{ organization: acme, credits: "100", note: "Gift", reference: "gift" },
  });

  for (const each of [boards, projects.sites]) await world.permit(each, `organization:${acme}`);
  const agent = await connectAgent(mia, boards, acme);
  const inKit = await connectAgent(mia, kit, acme, undefined, undefined, ["*"]);
  const key = shown(
    await mia.submit("/agents", "key", {
      ...{ name: "Script", project: boards.id, organization: acme, scope: ["read"] },
    }),
  );
  await mia.post(allowPage(harness, boards), {
    ...{ do: "allow", organization: acme, scope: ["read", "write"] },
  });
  const reservation = await world.call(boards, "reserve", {
    ...{ organization: acme, person: ids.mia, reference: "turn-1", what: "Work" },
    ...{ credits: 5, minutes: 30 },
  });
  const link = shown(
    await ada.submit(`/organizations/${acme}/people`, "invite", { email: "new@example.com" }),
  );
  const [invitation] = await all<{ id: string }>(
    db,
    sql`SELECT id FROM invitations WHERE email = 'new@example.com'`,
  );

  const before = await stored(db);
  const started = world.ports.clock;
  const browsers = { olive, ada, mia, noa, eve };
  const cookies = Object.values(browsers).map((one) => [one, new Map(one.cookies)] as const);
  return {
    ...{ world, db, acme, elsewhere, projects, ids, group, key, link, reservation },
    ...{ invitation: invitation?.id ?? "", agent, inKit, ...browsers },
    /** Somebody who is not signed in. */
    stranger: new Browser(world),
    /** Mia's agents, as the page lists them. */
    connections: async () =>
      [...(await mia.page("/agents")).matchAll(/name="id" value="(con_\w+)"/g)].map(
        ([, id = ""]) => id,
      ),
    async reset() {
      await Promise.all(world.deferred.splice(0));
      await restore(db, before);
      world.ports.clock = started;
      for (const [browser, had] of cookies) {
        browser.cookies.clear();
        for (const [name, value] of had) browser.cookies.set(name, value);
      }
    },
  };
}
export type Cast = Awaited<ReturnType<typeof cast>>;

/** Where a person allows one project to work in another. */
export const allowPage = (from: Project, to: Project) =>
  `/agents/allow?${new URLSearchParams({ project: from.id, resource: to.resource, return: from.origin })}`;
