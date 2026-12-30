/** What must hold on every database. Each target runs it against its own `Sql`. */
import type { Principal } from "@agent-access/client";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { all, sql } from "../src/db/sql.ts";
import { migrate, type Sql } from "../src/index.ts";
import {
  acceptAsNew,
  type Browser,
  connectAgent,
  idOf,
  join,
  organization,
  type Project,
  World,
} from "./support.ts";

export interface Harness {
  db: Sql;
  /** Two connections to one database without tables. */
  empty: [Sql, Sql];
  close(): Promise<void>;
}

export function conformance(name: string, start: () => Promise<Harness>) {
  describe(name, () => {
    let harness: Harness;
    let world: World;
    let olive: Browser;
    let mia: Browser;
    let acme: string;
    let boards: Project;
    let miaId: string;
    const reserve = (reference: string, credits: number, person: string | null = miaId) =>
      world.ask(boards, "reserve", {
        ...{ organization: acme, person, reference, credits },
        ...{ what: "Agent work", minutes: 30 },
      });

    beforeAll(async () => {
      harness = await start();
      world = await World.start({}, harness.db);
      olive = await world.operator();
      acme = await organization(olive);
      boards = await world.project();
      mia = await join(olive, acme, { name: "Mia Member", email: "mia@example.com" });
      miaId = await idOf(mia, boards);
    }, 60_000);
    afterAll(() => harness?.close());

    test("member pages continue from the selected directory", async () => {
      const principals: Principal[] = [`organization:${acme}`];
      const [first] = await world.call(boards, "members", { principals });
      const [tail] = await world.call(boards, "members", { principals, offset: 1 });
      expect(tail?.people).toEqual(first?.people.slice(1));
    });
    test("servers that start together on an empty database both get every table", async () => {
      const [one, two] = harness.empty;
      await Promise.all([migrate(one), migrate(two)]);
      await migrate(one);
      expect(await all(two, { sql: "SELECT COUNT(*) AS n FROM memberships" })).toEqual([{ n: 0 }]);
    });

    test("a Kit pass follows the original user, product selection and revocation", async () => {
      const kit = await world.project("Kit");
      const sites = await world.project("Sites");
      const shared = {
        target: boards.id,
        principals: [`member:${acme}:${miaId}`],
        scopes: ["read", "write"] as ("read" | "write")[],
      };
      const grants = [shared];
      world.config.kit = { gateway: kit.id, grants };
      try {
        const one = await connectAgent(mia, kit, acme, ["read"], undefined, [boards.id]);
        const two = await connectAgent(mia, kit, acme, undefined, undefined, ["*"]);
        const ask = (token: string, destination = boards) =>
          world.call(kit, "delegate", { token, resource: destination.resource });
        const pass = await ask(one.access_token);
        const who = await world.call(boards, "agent", { token: pass.token });
        expect(who).toMatchObject({ organization: acme, person: { id: miaId }, scopes: ["read"] });
        await expect(world.call(sites, "agent", { token: pass.token })).rejects.toThrow(
          "not_found",
        );
        await expect(ask(pass.token)).rejects.toThrow("forbidden");
        grants.push({ ...shared, target: sites.id });
        await expect(ask(one.access_token, sites)).rejects.toThrow("forbidden");
        const other = await ask(two.access_token, sites);
        await mia.submit("/agents", "remove", { id: who.agent.id });
        await expect(world.call(boards, "agent", { token: pass.token })).rejects.toThrow(
          "not_found",
        );
        expect((await world.call(sites, "agent", { token: other.token })).scopes).toEqual([
          "read",
          "write",
        ]);
        shared.principals.length = 0;
        await expect(world.call(sites, "agent", { token: other.token })).rejects.toThrow(
          "not_found",
        );
      } finally {
        delete world.config.kit;
      }
    });

    test("a Harness project may use exactly the chosen Kit products", async () => {
      const harness = await world.project("Harness");
      const kit = await world.project(
        "Workbench Kit",
        ["read", "write"],
        "https://workbench-kit.example.com",
      );
      const extra = await world.project("Other");
      world.config.kit = {
        gateway: kit.id,
        grants: [boards.id, extra.id].map((target) => ({
          target,
          principals: [`organization:${acme}`],
          scopes: ["read", "write"],
        })),
      };
      try {
        const query = new URLSearchParams({
          project: harness.id,
          resource: kit.resource,
          return: harness.origin,
        });
        await mia.post(`/agents/allow?${query}`, {
          do: "allow",
          organization: acme,
          scope: ["read"],
          product: [boards.id],
        });
        const { token } = await world.call(harness, "pass", {
          person: miaId,
          resource: kit.resource,
        });
        const pass = await world.call(kit, "delegate", { token, resource: boards.resource });
        expect(await world.call(boards, "agent", { token: pass.token })).toMatchObject({
          person: { id: miaId },
          scopes: ["read"],
        });
        await expect(
          world.call(kit, "delegate", { token, resource: extra.resource }),
        ).rejects.toThrow("forbidden");
      } finally {
        delete world.config.kit;
      }
    });

    test("a future-products grant cannot include personal memory", async () => {
      const kit = await world.project(
        "Kit privacy",
        ["read", "write"],
        "https://privacy-kit.example.com",
      );
      const memory = await world.project(
        "Personal memory",
        ["read", "write"],
        "https://privacy-memory.example.com",
      );
      world.config.kit = {
        gateway: kit.id,
        personal: [memory.id],
        grants: [memory.id, boards.id].map((target) => ({
          target,
          principals: [`organization:${acme}`],
          scopes: ["read"],
        })),
      };
      try {
        const ask = async (products: string[]) => {
          const grant = await connectAgent(mia, kit, acme, undefined, undefined, products);
          return world.call(kit, "delegate", {
            token: grant.access_token,
            resource: memory.resource,
          });
        };
        await expect(ask(["*"])).rejects.toThrow("forbidden");
        const pass = await ask(["*", memory.id]);
        const read = () => world.call(memory, "agent", { token: pass.token });
        expect(await read()).toMatchObject({ scopes: ["read"], kit: { personal: true } });
        await world.ports.db.batch([sql`UPDATE kit_passes SET expires_at='2000-01-01'`]);
        await expect(read()).rejects.toThrow("not_found");
      } finally {
        delete world.config.kit;
      }
    });

    test("a live Kit pass loses write access on group removal and stops when membership ends", async () => {
      const team = await organization(olive, "Kit test organization");
      const kit = await world.project(
        "Team Kit",
        ["read", "write"],
        "https://team-kit.example.com",
      );
      const pilot = await join(olive, team, {
        name: "Pilot Editor",
        email: "kit-editor@example.com",
      });
      const id = await idOf(pilot, boards);
      const path = `/organizations/${team}/groups`;
      const html = await olive.submit(path, "create", { name: "Kit editors" });
      const group = /name="group" value="(grp_\w+)"/.exec(html)?.[1] ?? "";
      await olive.submit(path, "put-in", { group, person: id });
      world.config.kit = {
        gateway: kit.id,
        grants: [
          { target: boards.id, principals: [`organization:${team}`], scopes: ["read"] },
          { target: boards.id, principals: [`group:${group}`], scopes: ["write"] },
        ],
      };
      try {
        const grant = await connectAgent(pilot, kit, team, undefined, undefined, [boards.id]);
        const request = { token: grant.access_token, resource: boards.resource };
        await expect(world.call(boards, "delegate", request)).rejects.toThrow("forbidden");
        await expect(
          world.call(kit, "delegate", { ...request, resource: `${boards.resource}/other` }),
        ).rejects.toThrow("forbidden");
        const pass = await world.call(kit, "delegate", request);
        const read = () => world.call(boards, "agent", { token: pass.token });
        expect((await read()).scopes).toEqual(["read", "write"]);
        await olive.submit(path, "take-out", { group, person: id });
        expect((await read()).scopes).toEqual(["read"]);
        const limited = await world.call(kit, "delegate", request);
        await olive.submit(path, "put-in", { group, person: id });
        expect((await world.call(boards, "agent", { token: limited.token })).scopes).toEqual([
          "read",
        ]);
        await olive.submit(`/organizations/${team}/people`, "remove", { person: id });
        await expect(read()).rejects.toThrow("not_found");
        await expect(world.call(kit, "delegate", request)).rejects.toThrow("forbidden");
      } finally {
        delete world.config.kit;
      }
    });

    test("a colleague is found by any part of their name or address, and nobody else is", async () => {
      const find = (text: string) =>
        world.call(boards, "search", { person: miaId, organization: acme, text });
      expect(await find("OLIVE@")).toEqual([
        expect.objectContaining({
          kind: "person",
          name: "Olive Owner",
          detail: "olive@example.com",
        }),
      ]);
      expect((await find("")).map((row) => row.kind)).toEqual(["organization", "person", "person"]);
      expect(await find("%")).toEqual([]);
      const stranger = await organization(olive, "Other");
      expect(
        await world.call(boards, "search", { person: miaId, organization: stranger, text: "" }),
      ).toEqual([]);
    });

    test("leaving an organization ends what was shared with a colleague, and what worked for them", async () => {
      const gus = await join(olive, acme, { name: "Gus", email: "gus@example.com" });
      const id = await idOf(gus, boards);
      const groups = await olive.submit(`/organizations/${acme}/groups`, "create", {
        name: "Design",
      });
      const group = /name="group" value="(grp_\w+)"/.exec(groups)?.[1] ?? "";
      await olive.submit(`/organizations/${acme}/groups`, "put-in", { group, person: id });
      const { access_token: token } = await connectAgent(gus, boards, acme);
      expect(await world.principals(boards, id)).toEqual([
        ...[`person:${id}`, `member:${acme}:${id}`, `organization:${acme}`, `group:${group}`],
      ]);
      expect(await world.call(boards, "agent", { token })).toMatchObject({
        organization: acme,
        scopes: ["read", "write"],
        principals: [`member:${acme}:${id}`, `organization:${acme}`, `group:${group}`],
      });

      const chat = await world.project("Chat");
      const asked = { person: id, resource: boards.resource };
      await expect(world.call(chat, "pass", asked)).rejects.toThrow("forbidden");
      const page = new URLSearchParams({ project: chat.id, resource: boards.resource });
      page.set("return", chat.origin);
      await gus.post(`/agents/allow?${page}`, { do: "allow", organization: acme, scope: ["read"] });
      const { token: pass } = await world.call(chat, "pass", asked);
      expect(await world.call(boards, "agent", { token: pass })).toMatchObject({
        ...{ agent: { name: "Chat" }, organization: acme, scopes: ["read"] },
      });

      const everyWay = (await world.principals(boards, id)) as Principal[];
      const behind = async () => {
        const found = await world.call(boards, "members", {
          principals: [...everyWay, "everyone"],
        });
        return found.map(({ people }) => people.map(({ name }) => name));
      };
      expect(await behind()).toEqual([
        ...[["Gus"], ["Gus"], ["Gus", "Mia Member", "Olive Owner"], ["Gus"], []],
      ]);

      await olive.submit(`/organizations/${acme}/people`, "remove", { person: id });
      expect(await world.principals(boards, id)).toEqual([`person:${id}`]);
      expect(await behind()).toEqual([["Gus"], [], ["Mia Member", "Olive Owner"], [], []]);
      for (const each of [token, pass])
        await expect(world.call(boards, "agent", { token: each })).rejects.toThrow("not_found");
      await expect(world.call(chat, "pass", asked)).rejects.toThrow("forbidden");
      expect(
        await world.call(boards, "describe", {
          principals: [`member:${acme}:${id}`, `member:${acme}:${miaId}`, "everyone"],
        }),
      ).toMatchObject([
        { name: "Gus", detail: "No longer has access" },
        { name: "Mia Member", detail: "mia@example.com" },
        { kind: "everyone" },
      ]);
    });

    test("someone from outside is let in by the invitation they accepted, until it is removed", async () => {
      const { listed, url } = await world.call(boards, "invite", {
        ...{ person: miaId, organization: acme, email: "Out@Else.example", about: "Roadmap" },
        returnTo: `${boards.origin}/b/1`,
      });
      expect(listed).toMatchObject({ kind: "invite", waiting: true });
      const guest = await acceptAsNew(world, url ?? "", "Oona Outside");
      const id = await idOf(guest, boards);
      expect(await world.principals(boards, id)).toEqual([`person:${id}`, listed.principal]);
      const behind = async () => {
        const [found] = await world.call(boards, "members", { principals: [listed.principal] });
        return found?.people.map(({ name }) => name);
      };
      expect(await behind()).toEqual(["Oona Outside"]);

      // Turning the rule off closes it, and turning it on again opens it.
      const settings = `/organizations/${acme}/settings`;
      await olive.submit(settings, "rules", { public: "on" });
      expect(await world.principals(boards, id)).toEqual([`person:${id}`]);
      expect(await behind()).toEqual([]);
      await olive.submit(settings, "rules", { public: "on", outside: "on" });
      expect(await world.principals(boards, id)).toContain(listed.principal);

      const invitation = listed.principal.replace("invite:", "");
      await olive.submit(`/organizations/${acme}/people`, "withdraw", { id: invitation });
      expect(await world.principals(boards, id)).toEqual([`person:${id}`]);
    });

    test("work that starts together cannot spend the same credits twice", async () => {
      await olive.submit("/server/organizations", "credits", {
        ...{ organization: acme, credits: "10", note: "Gift", reference: "gift-1" },
      });
      await expect(
        olive.submit("/server/organizations", "credits", {
          ...{ organization: acme, credits: "10", note: "Gift", reference: "gift-1" },
        }),
      ).rejects.toThrow(/added already/);

      const answers = await Promise.all(
        Array.from({ length: 8 }, (_, i) => reserve(`race-${i}`, 3)),
      );
      const codes = answers.map((answer) => answer.status).sort();
      expect(codes.filter((code) => code === 200)).toHaveLength(3);
      expect(codes.every((code) => [200, 402, 409].includes(code))).toBe(true);

      const reserved: { id: string }[] = [];
      for (const answer of answers)
        if (answer.ok) reserved.push((await answer.json()) as { id: string });
      const settle = (id: string, credits: number) => world.call(boards, "settle", { id, credits });
      const [first, second, third] = reserved.map(({ id }) => id) as [string, string, string];
      expect(await settle(first, 1.5)).toEqual({ available: 2.5 });
      expect(await settle(first, 1.5)).toEqual({ available: 2.5 });
      expect(await settle(second, 0)).toEqual({ available: 5.5 });
      // It cost more than there was. The work is done, so it is charged.
      expect(await settle(third, 9)).toEqual({ available: -0.5 });
      const refused = await reserve("after", 0.001);
      expect(refused.status).toBe(402);
      expect(await refused.json()).toMatchObject({ error: { code: "no_credits" } });
      expect(await olive.page(`/organizations/${acme}/usage`)).toContain("10.5");
    });

    test("work with nobody signed in uses the balance, and nobody's limit", async () => {
      await olive.submit("/server/organizations", "credits", {
        ...{ organization: acme, credits: "5.5", note: "Gift", reference: "gift-2" },
      });
      // Less than the work costs, and it is about members.
      await olive.submit(`/organizations/${acme}/settings`, "limit", { limit: "1" });
      const answer = await reserve("night-1", 4, null);
      expect(answer.status).toBe(200);
      const { id } = (await answer.json()) as { id: string };
      expect(await (await reserve("night-1", 4, null)).json()).toMatchObject({ id });
      // Neither may take over what the other started.
      expect((await reserve("night-1", 4)).status).toBe(400);
      expect(await (await reserve("night-2", 2, null)).json()).toMatchObject({
        error: { code: "no_credits" },
      });
      expect(await world.call(boards, "settle", { id, credits: 3.25 })).toEqual({
        available: 1.75,
      });
      expect(await (await reserve("night-1", 4, null)).json()).toMatchObject({
        error: { code: "already_paid" },
      });
      const nowhere = await world.ask(boards, "reserve", {
        ...{ organization: "org_none", person: null, reference: "night-3", credits: 1 },
        ...{ what: "Agent work", minutes: 30 },
      });
      expect(nowhere.status).toBe(404);

      const page = await olive.page(`/organizations/${acme}/usage`);
      expect(page).toContain("In the background");
      expect(page).toContain("3.25");
      expect(await mia.page(`/organizations/${acme}/usage`)).not.toContain("3.25");
      await olive.submit(`/organizations/${acme}/settings`, "limit", { limit: "" });
    });

    test("the last admin cannot leave, whoever tries first", async () => {
      const people = `/organizations/${acme}/people`;
      const oliveId = await idOf(olive, boards);
      await olive.submit(people, "role", { person: miaId, role: "admin" });
      const answers = await Promise.all([
        olive.post(people, { do: "role", person: miaId, role: "member" }),
        mia.post(people, { do: "role", person: oliveId, role: "member" }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).not.toEqual([303, 303]);
      const page = await olive.page(people);
      expect(page.match(/>Admin<\/span>/g)?.length).toBeGreaterThanOrEqual(1);
    });
  });
}
