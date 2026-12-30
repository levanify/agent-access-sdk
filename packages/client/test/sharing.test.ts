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

async function change(
  by: Name,
  whom: Name,
  role: Role | null,
  store = simple,
  /** What somebody else does while the body comes in, or once the shares were read. */
  meanwhile: { body?: () => void; shares?: () => void } = {},
) {
  const item = { name: "Plan", url: `${ORIGIN}/b/1`, organization: acme, roles, ...store };
  const init = {
    method: role ? "POST" : "DELETE",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    duplex: "half",
    body: new ReadableStream({
      async start(body) {
        await later();
        meanwhile.body?.();
        body.enqueue(
          new TextEncoder().encode(JSON.stringify({ principal: principal(whom), role })),
        );
        body.close();
      },
    }),
  };
  const request = new Request(`${ORIGIN}/b/1/sharing`, init);
  const who = (await people.identity(id[by])) as Identity;
  const list = async () => shares;
  const put: SharedItem["put"] = (share, check) => {
    meanwhile.shares?.();
    return store.put(share, check);
  };
  return (await answerSharing(people, request, who, { ...item, list, put })).status;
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
  ["each other", "Ann", "Lee", 403],
  ["themselves", "Lee", "Ann", 409],
] as const)(
  "two owners who remove %s at once leave one, when the store checks",
  async (_, a, b, no) => {
    owned("Lee", "Ann");
    const answers = [change("Lee", a, null, careful), change("Ann", b, null, careful)];
    expect((await Promise.all(answers)).sort()).toEqual([200, no]);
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

test.each([
  ["they are no owner any more", null],
  ["they have a lower role by then", "editor"],
] as const)("nobody makes another person owner when %s", async (_, now) => {
  const demoted = () => {
    owned("Ann");
    if (now) shares.push({ principal: principal("Lee"), role: now });
  };
  // In the step that changes it, for a store that checks.
  owned("Lee", "Ann");
  expect(await change("Lee", "Kim", "owner", careful, { shares: demoted })).toBe(403);
  expect(owners()).toEqual([principal("Ann")]);
  // While the request is still coming in, for every store.
  owned("Lee", "Ann");
  expect(await change("Lee", "Kim", "owner", simple, { body: demoted })).toBe(403);
  expect(owners()).toEqual([principal("Ann")]);
});

test("whoever may share without being on the list still can", async () => {
  owned("Ann");
  expect(await change("Lee", "Kim", "viewer", careful)).toBe(200);
});
