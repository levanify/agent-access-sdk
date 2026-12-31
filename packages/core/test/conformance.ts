/** What must hold on every database. Each target runs it against its own `Sql`. */
import type { ActionRecord, Principal, RecordedAction } from "@agent-access/client";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { all, sql } from "../src/db/sql.ts";
import { migrate, type Sql } from "../src/index.ts";
import {
  acceptAsNew,
  type Browser,
  connectAgent,
  idOf,
  join,
  OWNER_KEY,
  organization,
  type Project,
  World,
} from "./support.ts";
import { upgrade } from "./upgrade.ts";

export interface Harness {
  db: Sql;
  /** Two connections to one database without tables. */
  empty: [Sql, Sql];
  /** Another one without tables. */
  old: Sql;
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

    upgrade(() => harness.old);

    describe("Agent Kit", () => {
      let kit: Project;
      const productsOf = (token: string, handle?: string) =>
        world.call(kit, "products", { token, handle });
      const passFor = async (token: string, handle: string) => {
        const [product] = await productsOf(token, handle);
        return product?.pass.token ?? "";
      };
      const who = (product: Project, token: string) => world.call(product, "agent", { token });

      beforeAll(async () => {
        kit = await world.gateway();
      });

      test("a pass follows the person, what they chose and what is permitted", async () => {
        const sites = await world.project("Sites");
        const mine = `member:${acme}:${miaId}` as const;
        await world.permit(boards, mine);
        const one = await connectAgent(mia, kit, acme, ["read"], undefined, [boards.id]);
        const two = await connectAgent(mia, kit, acme, undefined, undefined, ["*"]);
        const pass = await passFor(one.access_token, "boards");
        const agent = await who(boards, pass);
        expect(agent).toMatchObject({
          ...{ organization: acme, person: { id: miaId }, scopes: ["read"] },
          kit: { personal: false },
        });
        await expect(who(sites, pass)).rejects.toThrow("not_found");
        expect(await productsOf(pass)).toEqual([]);

        // Added later: only for whoever chose everything.
        await world.permit(sites, mine);
        expect(await productsOf(one.access_token, "sites")).toEqual([]);
        expect((await productsOf(two.access_token)).map(({ handle }) => handle)).toEqual([
          "boards",
          "sites",
        ]);
        const other = await passFor(two.access_token, "sites");
        await mia.submit("/agents", "remove", { id: agent.agent.id });
        await expect(who(boards, pass)).rejects.toThrow("not_found");
        expect((await who(sites, other)).scopes).toEqual(["read", "write"]);
        await world.permit(sites, mine, []);
        await expect(who(sites, other)).rejects.toThrow("not_found");
        await expect(world.call(boards, "products", { token: two.access_token })).rejects.toThrow(
          "forbidden",
        );
        await world.permit(boards, mine, []);
      });

      test("another project may use exactly the products that a person chose for it", async () => {
        const harness = await world.project("Harness");
        const extra = await world.project("Other");
        for (const each of [boards, extra]) await world.permit(each, `organization:${acme}`);
        const query = new URLSearchParams({
          ...{ project: harness.id, resource: kit.resource, return: harness.origin },
        });
        await mia.post(`/agents/allow?${query}`, {
          ...{ do: "allow", organization: acme, scope: ["read"], product: [boards.id] },
          allProducts: "yes",
        });
        const { token } = await world.call(harness, "pass", {
          ...{ person: miaId, resource: kit.resource },
        });
        const products = await productsOf(token);
        expect(products.map(({ handle, scopes }) => [handle, scopes])).toEqual([
          ["boards", ["read"]],
        ]);
        expect(await who(boards, products[0]?.pass.token ?? "")).toMatchObject({
          ...{ person: { id: miaId }, scopes: ["read"] },
        });
      });

      test("what is personal is never part of all products, and a pass ends by itself", async () => {
        const memory = await world.project(
          "Memory",
          ["read", "write"],
          "https://memory.example.com",
          "/mcp",
          "personal",
        );
        await world.permit(memory, `organization:${acme}`, ["read"]);
        const all = await connectAgent(mia, kit, acme, undefined, undefined, ["*"]);
        expect(await productsOf(all.access_token, "memory")).toEqual([]);
        const both = await connectAgent(mia, kit, acme, undefined, undefined, ["*", memory.id]);
        const token = await passFor(both.access_token, "memory");
        expect(await who(memory, token)).toMatchObject({
          ...{ scopes: ["read"], kit: { personal: true } },
        });
        await world.ports.db.batch([sql`UPDATE kit_passes SET expires_at = '2000-01-01'`]);
        await expect(who(memory, token)).rejects.toThrow("not_found");
      });

      test("a live pass loses what a group gave, and stops when membership ends", async () => {
        const team = await organization(olive, "Kit test organization");
        const pilot = await join(olive, team, { name: "Pilot", email: "pilot@example.com" });
        const id = await idOf(pilot, boards);
        const path = `/organizations/${team}/groups`;
        const html = await olive.submit(path, "create", { name: "Kit editors" });
        const group = /name="group" value="(grp_\w+)"/.exec(html)?.[1] ?? "";
        await olive.submit(path, "put-in", { group, person: id });
        await world.permit(boards, `organization:${team}`, ["read"]);
        await world.permit(boards, `group:${group}`, ["read", "write"]);
        const { access_token } = await connectAgent(pilot, kit, team, undefined, undefined, ["*"]);
        const pass = await passFor(access_token, "boards");
        expect((await who(boards, pass)).scopes).toEqual(["read", "write"]);
        await olive.submit(path, "take-out", { group, person: id });
        expect((await who(boards, pass)).scopes).toEqual(["read"]);
        const limited = await passFor(access_token, "boards");
        await olive.submit(path, "put-in", { group, person: id });
        expect((await who(boards, limited)).scopes).toEqual(["read"]);
        await olive.submit(`/organizations/${team}/people`, "remove", { person: id });
        await expect(who(boards, pass)).rejects.toThrow("not_found");
        expect(await productsOf(access_token)).toEqual([]);
      });

      test("an organization that is made while a product becomes standard gets it, and once", async () => {
        const notes = await world.project("Notes");
        const { id: project } = notes;
        const standard = (scopes: string[], existing = false) =>
          world.operate("standard", { project, scopes, existing });
        const made = await Promise.all(
          [0, 1, 2, 3, 4, 5, 6, 7].map(async (at) => {
            if (at === 3 || at === 5) return void (await standard(["read"], true));
            const answer = await world.operate("organization", { name: `At once ${at}` });
            return (answer as { id: string }).id;
          }),
        );
        const { permits, organizations } = (await world.operate("server", {})) as {
          permits: { project: string; principal: string; scopes: string[] }[];
          organizations: { id: string }[];
        };
        const found = permits.filter((one) => one.project === project);
        expect(made.filter(Boolean)).toHaveLength(6);
        expect(found.map(({ principal }) => principal).sort()).toEqual(
          organizations.map(({ id }) => `organization:${id}`).sort(),
        );
        await standard([]);
        await world.operate("disconnect", { id: project });
      });

      test("a product that is connected several times at one moment is there once", async () => {
        const url = "https://twice.example.com";
        const input = { name: "Twice", url, callback: `${url}/cb`, resource: `${url}/mcp` };
        const connect = async () => {
          const answer = await world.fetch("/v1/operator/connect", {
            ...{ method: "POST", headers: { authorization: `Bearer ${OWNER_KEY}` } },
            body: JSON.stringify({ ...input, scopes: ["read"] }),
          });
          return answer.status;
        };
        const answers = await Promise.all([1, 2, 3, 4].map(connect));
        expect(answers.sort()).toEqual([200, 409, 409, 409]);
      });

      test("each call of an agent is listed once, and only in its organization", async () => {
        const [team, elsewhere] = [
          await organization(olive, "Watched"),
          await organization(olive, "Unwatched"),
        ];
        const person = await idOf(olive, boards);
        const report = (from: Project, more: Partial<ActionRecord> = {}) =>
          world.call(from, "record", {
            actions: [
              {
                ...{ id: crypto.randomUUID(), at: new Date().toISOString(), trace: null },
                ...{ organization: team, person, connection: "con_gone", action: "edit_board" },
                ...{ outcome: "ok", item: "board_1", ms: 12, ...more },
              },
            ],
          });
        const list = async (organization = team) => {
          world.ports.clock = new Date(world.ports.clock.getTime() + 60_000);
          const answer = await world.operate("actions", { organization });
          return (answer as { actions: RecordedAction[] }).actions;
        };
        const trace = crypto.randomUUID();
        const lost = crypto.randomUUID();
        const id = crypto.randomUUID();
        await report(kit, { trace, product: "boards", outcome: "unconfirmed" });
        await report(kit, { trace: lost, product: "boards", outcome: "unconfirmed" });
        expect((await list()).map(({ outcome }) => outcome)).toEqual([
          "unconfirmed",
          "unconfirmed",
        ]);
        // The product was only slow. Its word counts, and saying it twice changes nothing.
        for (let time = 0; time < 2; time++) await report(boards, { id, trace });
        expect((await list()).map((one) => [one.trace, one.outcome]).sort()).toEqual(
          [
            [lost, "unconfirmed"],
            [trace, "ok"],
          ].sort(),
        );
        expect(await list(elsewhere)).toEqual([]);
        await expect(report(boards, { product: "sites" })).rejects.toThrow("invalid");
        await expect(report(boards, { action: "Edited the plan" })).rejects.toThrow("invalid");
        const page = await olive.page(`/organizations/${team}/actions?show=trouble`);
        expect(page).toContain("Not confirmed");
        expect(page).not.toContain("Done");
      });

      test("nothing readable is left of a product that becomes personal while it reports", async () => {
        const team = await organization(olive, "Private");
        const diary = await world.project("Diary");
        const report = (at: number) =>
          world.call(diary, "record", {
            actions: Array.from({ length: 5 }, () => ({
              ...{ id: crypto.randomUUID(), at: new Date().toISOString(), trace: null },
              ...{ organization: team, person: "usr_1", connection: "con_1", ms: 1 },
              ...{ action: "forget_doctor", outcome: "ok" as const, item: `note_${at}` },
            })),
          });
        const { id, origin: url, callback, resource } = diary;
        const change = { id, name: "Diary", url, callback, resource, kind: "personal" };
        const update = () => world.operate("update", { ...change, scopes: ["read", "write"] });
        await Promise.all([0, 1, 2, 3].map((at) => (at === 1 ? update() : report(at))));
        const page = await olive.page(`/organizations/${team}/actions`);
        expect(page).toContain("Diary");
        expect(page).not.toMatch(/forget_doctor|note_/);
      });

      test("a program that follows the list gets each call once, and hears what replaces one", async () => {
        const team = await organization(olive, "Followed");
        const start = world.ports.clock.getTime();
        const at = (seconds: number) => {
          world.ports.clock = new Date(start + seconds * 1000);
        };
        const report = async (from: Project, count = 1, more: Partial<ActionRecord> = {}) => {
          const actions = Array.from({ length: count }, () => ({
            ...{ id: crypto.randomUUID(), at: new Date().toISOString(), trace: null },
            ...{ organization: team, person: "usr_1", connection: "con_1", action: "edit_board" },
            ...{ outcome: "ok" as const, item: null, ms: 1, ...more },
          }));
          await world.call(from, "record", { actions });
          return actions.map(({ id }) => id).sort();
        };
        let after = "";
        const follow = async () => {
          const input = { organization: team, after };
          const { actions, next } = (await world.operate("actions", input)) as {
            actions: RecordedAction[];
            next: string;
          };
          after = next;
          return actions;
        };
        expect(await follow()).toEqual([]);

        const trace = crypto.randomUUID();
        const [asked] = await report(kit, 1, { trace, product: "boards", outcome: "unconfirmed" });
        at(60);
        expect(await follow()).toMatchObject([{ id: asked, outcome: "unconfirmed" }]);
        expect((await follow())[0]).toBeUndefined();
        const [done] = await report(boards, 1, { trace });
        at(120);
        expect(await follow()).toMatchObject([{ id: done, trace, outcome: "ok", replaces: asked }]);

        // Two servers: what the slower one began first is stored after what the other one stored.
        at(140);
        const second = await report(boards);
        at(145);
        await follow();
        at(139);
        const first = await report(boards);
        at(200);
        expect((await follow()).map(({ id }) => id)).toEqual([...first, ...second]);

        // More at one moment than fit in an answer.
        const many = [...(await report(boards, 100)), ...(await report(boards, 50))].sort();
        at(260);
        const pages = [await follow(), await follow()];
        expect(pages.map(({ length }) => length)).toEqual([100, 50]);
        expect(pages.flat().map(({ id }) => id)).toEqual(many);
        expect(pages.flat().some((one) => "replaces" in one)).toBe(false);
        expect(await follow()).toEqual([]);
      });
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
      expect(page).toContain(">3.25<");
      expect(await mia.page(`/organizations/${acme}/usage`)).not.toContain(">3.25<");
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
