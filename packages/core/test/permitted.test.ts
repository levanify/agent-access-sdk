/**
 * Which products a connection to Kit gets, for every combination of permit, kind, choice, scope and
 * membership. The model below says it in a few lines, and the server has to agree with it.
 */
import { type ProjectKind, SCOPES, type Scope } from "@agent-access/client";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { all, sql } from "../src/db/sql.ts";
import type { Statement } from "../src/index.ts";
import { allowPage } from "./cast.ts";
import {
  type Browser,
  connectAgent,
  idOf,
  join,
  organization,
  type Project,
  World,
} from "./support.ts";

const LEVELS: Scope[][] = [[], ["read"], ["read", "write"]];
const every = <A, B>(as: readonly A[], bs: readonly B[]) =>
  as.flatMap((a) => bs.map((b): [A, B] => [a, b]));

/** A product for each combination of what it is and to whom it is permitted. */
interface Case {
  kind: ProjectKind;
  offers: Scope[];
  permits: { everybody: Scope[]; group: Scope[]; member: Scope[] };
}
const CASES: Case[] = every(
  every(["work", "personal"] as const, LEVELS.slice(1)),
  every(LEVELS, every(LEVELS, LEVELS)),
).map(([[kind, offers], [everybody, [group, member]]]) => ({
  ...{ kind, offers, permits: { everybody, group, member } },
}));

/** What the connection and its person are at one moment. */
interface State {
  /** How the choice is stored. */
  chosen: { star: boolean; plain: boolean; private: boolean };
  /** What the person allowed, and what the token was given for. */
  allowed: Scope[];
  asked: Scope[];
  member: "no" | "yes" | "and in the group";
}
const BOTH = [false, true] as const;
const STATES: State[] = every(
  every(BOTH, every(BOTH, BOTH)),
  every(every([...LEVELS.slice(1), ["write"] as Scope[]], LEVELS.slice(1)), [
    "no",
    "yes",
    "and in the group",
  ] as const),
).map(([[star, [plain, hidden]], [[allowed, asked], member]]) => ({
  ...{ chosen: { star, plain, private: hidden }, allowed, asked, member },
}));
const FULL: State = {
  chosen: { star: true, plain: true, private: true },
  ...{ allowed: ["read", "write"], asked: ["read", "write"], member: "and in the group" },
};

/** The whole rule. */
function expected({ kind, offers, permits }: Case, state: State): Scope[] {
  const { chosen, allowed, asked, member } = state;
  const isChosen = kind === "personal" ? chosen.private : chosen.star || chosen.plain;
  if (!isChosen || member === "no") return [];
  const given = [
    ...[...permits.everybody, ...permits.member],
    ...(member === "and in the group" ? permits.group : []),
  ];
  const scopes = SCOPES.filter((scope) =>
    [offers, given, allowed, asked].every((list) => list.includes(scope)),
  );
  return scopes.includes("read") ? scopes : [];
}

let world: World;
let olive: Browser;
let mia: Browser;
let acme: string;
let miaId: string;
let group: string;
let kit: Project;
let token: string;
let products: Project[];

async function become({ chosen, allowed, asked, member }: State) {
  const targets = [
    ...(chosen.star ? ["*"] : []),
    ...(chosen.plain ? products.map(({ id }) => id) : []),
    ...(chosen.private ? products.map(({ id }) => `private:${id}`) : []),
  ];
  const statements: Statement[] = [
    sql`UPDATE connections SET kit_targets = ${JSON.stringify(targets)}, scopes = ${JSON.stringify(allowed)}`,
    sql`UPDATE auth_oauth_access_token SET scopes = ${JSON.stringify(asked)}`,
    sql`DELETE FROM memberships WHERE person_id = ${miaId}`,
    sql`DELETE FROM group_members`,
  ];
  if (member !== "no")
    statements.push(
      sql`INSERT INTO memberships (organization_id, person_id, role, joined_at)
          VALUES (${acme}, ${miaId}, 'member', '2026-01-01')`,
    );
  // Somebody who left stays in no group. A row that was left behind must not count.
  if (member !== "yes")
    statements.push(
      sql`INSERT INTO group_members (group_id, person_id) VALUES (${group}, ${miaId})`,
    );
  await world.ports.db.batch(statements);
}

beforeAll(async () => {
  // Passes last a minute.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  world = await World.start();
  olive = await world.operator();
  acme = await organization(olive);
  mia = await join(olive, acme, { name: "Mia", email: "mia@example.com" });
  kit = await world.gateway();
  miaId = await idOf(mia, kit);
  const page = await olive.submit(`/organizations/${acme}/groups`, "create", { name: "Design" });
  group = /name="group" value="(grp_\w+)"/.exec(page)?.[1] ?? "";
  products = [];
  for (const [at, { kind, offers, permits }] of CASES.entries()) {
    const product = await world.project(`P${at}`, offers, undefined, undefined, kind);
    products.push(product);
    // The operator's page adds up to this. It would refuse to write in a product that only reads.
    for (const [principal, scopes] of [
      [`organization:${acme}`, permits.everybody],
      [`group:${group}`, permits.group],
      [`member:${acme}:${miaId}`, permits.member],
    ] as const)
      if (scopes.length)
        await world.ports.db.batch([
          sql`INSERT INTO product_permits (project_id, principal, organization_id, scopes)
              VALUES (${product.id}, ${principal}, ${acme}, ${JSON.stringify(scopes)})`,
        ]);
  }
  ({ access_token: token } = await connectAgent(mia, kit, acme, undefined, undefined, ["*"]));
}, 60_000);
afterAll(() => void vi.useRealTimers());

test("a connection gets exactly the products that the rule gives it", async () => {
  for (const state of STATES) {
    await become(state);
    const found = await world.call(kit, "products", { token });
    const got = new Map(
      found.map(({ handle, scopes, personal }) => [handle, { scopes, personal }]),
    );
    const wanted = CASES.flatMap((one, at) => {
      const scopes = expected(one, state);
      return scopes.length
        ? [[`p${at}`, { scopes, personal: one.kind === "personal" }] as const]
        : [];
    });
    expect(got, JSON.stringify(state)).toEqual(new Map(wanted));
  }
}, 60_000);

test("a pass from before gives no more than it did, and no more than the rule gives now", async () => {
  // All pairs take a while, so that is for the night. Each state and each product is in some.
  const step = process.env.NIGHTLY ? 1 : 9;
  for (const given of [FULL, { ...FULL, allowed: ["read"] } satisfies State]) {
    await become(given);
    const passes = new Map(
      (await world.call(kit, "products", { token })).map(({ handle, pass }) => [
        handle,
        pass.token,
      ]),
    );
    for (const [turn, state] of STATES.entries()) {
      await become(state);
      for (let at = turn % step; at < CASES.length; at += step) {
        const [one, product] = [CASES[at] as Case, products[at] as Project];
        const pass = passes.get(`p${at}`);
        const before = expected(one, given);
        expect(Boolean(pass)).toBe(before.length > 0);
        if (!pass) continue;
        const answer = await world.ask(product, "agent", { token: pass });
        const { scopes = [] } = (await answer.json()) as { scopes?: Scope[] };
        const wanted = expected(one, state).filter((scope) => before.includes(scope));
        expect(scopes, JSON.stringify([one, state])).toEqual(wanted);
        const next = products[(at + 1) % products.length] as Project;
        expect((await world.ask(next, "agent", { token: pass })).status).toBe(404);
      }
    }
  }
}, 600_000);

test("a choice is kept as it was meant, whatever the form says", async () => {
  await become(FULL);
  await world.ports.db.batch([sql`DELETE FROM product_permits`]);
  const [one, two] = products as [Project, Project];
  const hidden = products.at(-1) as Project;
  const harness = await world.project("Harness");
  for (const available of [[one, two, hidden], [one, two], [one, hidden], [hidden], []]) {
    for (const each of [one, two, hidden])
      await world.permit(each, `organization:${acme}`, available.includes(each) ? ["read"] : []);
    for (let bits = 0; bits < 16; bits++) {
      const star = Boolean(bits & 8);
      const ticked = [one, two, hidden].filter((_, at) => bits & (1 << at));
      await world.ports.db.batch([sql`DELETE FROM connections WHERE client_id = ${harness.id}`]);
      const answer = await mia.post(allowPage(harness, kit), {
        ...{ do: "allow", organization: acme, scope: ["read"] },
        product: [...ticked.map(({ id }) => id), "project_unknown", "*"],
        ...(star && { allProducts: "yes" }),
      });
      const work = available.filter((each) => each !== hidden);
      const kept = ticked.filter((each) => available.includes(each));
      // "All" counts only when no box below it was emptied.
      const everything = star && work.length > 0 && work.every((each) => kept.includes(each));
      const wanted = [
        ...(everything ? ["*"] : kept.filter((each) => each !== hidden).map(({ id }) => id)),
        ...(kept.includes(hidden) ? [`private:${hidden.id}`] : []),
      ].sort();
      const [row] = await all<{ kit_targets: string }>(
        world.ports.db,
        sql`SELECT kit_targets FROM connections WHERE client_id = ${harness.id}`,
      );
      expect(answer.status).toBe(wanted.length ? 303 : 403);
      expect(row ? JSON.parse(row.kit_targets) : []).toEqual(wanted);
    }
  }
}, 60_000);
