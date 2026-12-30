/** Who still owns an item after its owners leave, or take each other away. */
import { beforeEach, expect, test } from "vitest";
import {
  answerSharing,
  type Identity,
  type Role,
  type Share,
  type SharedItem,
} from "../src/index.ts";
import { type Pretend, pretendPeople } from "../src/testing.ts";

const ORIGIN = "https://boards.example.com";
const roles: readonly Role[] = ["viewer", "editor", "owner"];
let people: Pretend;
let acme: string;
let shares: Share[];
const id = { Kim: "", Lee: "", Ann: "" };
type Name = keyof typeof id;
const principal = (name: Name) => `member:${acme}:${id[name]}` as const;

beforeEach(() => {
  people = pretendPeople({ origin: ORIGIN, resource: `${ORIGIN}/mcp`, scopes: ["read"] });
  acme = people.organization("Acme");
  for (const name of ["Kim", "Lee", "Ann"] as const) id[name] = people.person(name, acme).id;
});
const owned = (...by: Name[]) => {
  shares = by.map((name) => ({ principal: principal(name), role: "owner" }));
};
const owners = () => shares.filter(({ role }) => role === "owner").map((each) => each.principal);

/** A store that somebody else can use between two steps. */
const later = () => new Promise((resolve) => setTimeout(resolve));
const simple: Pick<SharedItem, "put" | "remove"> = {
  async put(share) {
    await later();
    shares = [...shares.filter((each) => each.principal !== share.principal), share];
  },
  async remove(gone) {
    await later();
    shares = shares.filter((each) => each.principal !== gone);
  },
};
/** One that checks again in the step that changes it. */
const careful: typeof simple = {
  async put(share, check) {
    await later();
    check(shares);
    shares = [...shares.filter((each) => each.principal !== share.principal), share];
  },
  async remove(gone, check) {
    await later();
    check(shares);
    shares = shares.filter((each) => each.principal !== gone);
  },
};

async function change(by: Name, whom: Name, role: Role | null, store = simple) {
  const item = { name: "Plan", url: `${ORIGIN}/b/1`, organization: acme, roles, ...store };
  const request = new Request(`${ORIGIN}/b/1/sharing`, {
    method: role ? "POST" : "DELETE",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ principal: principal(whom), role }),
  });
  const who = (await people.identity(id[by])) as Identity;
  const list = async () => shares;
  return (await answerSharing(people, request, who, { ...item, list })).status;
}

test.each([null, "editor"] as const)(
  "the last owner who is still here stays one, when others left (%s)",
  async (role) => {
    owned("Kim", "Lee");
    people.leave(id.Kim, acme);
    expect(await change("Lee", "Lee", role)).toBe(409);
    expect(owners()).toContain(principal("Lee"));
    // Who left can be taken off, and with another owner Lee can go.
    expect(await change("Lee", "Kim", null)).toBe(200);
    expect(await change("Lee", "Ann", "owner")).toBe(200);
    expect(await change("Lee", "Lee", role)).toBe(200);
    expect(owners()).toEqual([principal("Ann")]);
  },
);

test.each([
  ["each other", "Ann", "Lee"],
  ["themselves", "Lee", "Ann"],
] as const)(
  "two owners who remove %s at once leave one, when the store checks",
  async (_, a, b) => {
    owned("Lee", "Ann");
    const answers = [change("Lee", a, null, careful), change("Ann", b, null, careful)];
    expect((await Promise.all(answers)).sort()).toEqual([200, 409]);
    expect(owners()).toHaveLength(1);
  },
);

test("two owners who take a lower role at once leave one, when the store checks", async () => {
  owned("Lee", "Ann");
  const answers = [
    change("Lee", "Lee", "viewer", careful),
    change("Ann", "Ann", "viewer", careful),
  ];
  expect((await Promise.all(answers)).sort()).toEqual([200, 409]);
  expect(owners()).toHaveLength(1);
});
