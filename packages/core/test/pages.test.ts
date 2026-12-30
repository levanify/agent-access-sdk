/** Every page and every button of the portal, for everybody who could be there. */
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { packKey } from "../src/payments.ts";
import { PAGES } from "../src/portal/index.tsx";
import { organizationPages } from "../src/portal/organization.tsx";
import { allowPage, type Cast, cast, PACK, type Rows, stored } from "./cast.ts";
import { type Browser, location } from "./support.ts";

const PEOPLE = ["olive", "ada", "mia", "eve", "stranger"] as const;
type Who = (typeof PEOPLE)[number];
/** She runs the server, and made both organizations. */
const OPERATOR: Who[] = ["olive"];
const ADMINS: Who[] = ["olive", "ada"];
const MEMBERS: Who[] = ["olive", "ada", "mia"];
/** Eve is an admin, but of another organization. */
const SIGNED_IN: Who[] = ["olive", "ada", "mia", "eve"];

let c: Cast;
beforeAll(async () => {
  c = await cast();
  vi.stubGlobal("fetch", async () => Response.json({ url: "https://checkout.stripe.com/c/1" }));
});
afterEach(() => c.reset());
afterAll(() => vi.unstubAllGlobals());

const inAcme = (place: string) => (c: Cast) => `/organizations/${c.acme}/${place}`;
const at = (path: string) => () => path;

/** Who may open each. Nobody else learns more than that there is nothing for them. */
const VIEWS: Record<string, { path: (c: Cast) => string; for: Who[]; shows: string }> = {
  "/": { path: at("/"), for: SIGNED_IN, shows: "Your organizations" },
  "/agents": { path: at("/agents"), for: SIGNED_IN, shows: "Create a key" },
  "/agents/allow": {
    path: ({ projects }) => allowPage(projects.harness, projects.boards),
    for: SIGNED_IN,
    shows: "Allow Harness to use Boards?",
  },
  "/account": { path: at("/account"), for: SIGNED_IN, shows: "Sign out everywhere" },
  "/server/organizations": { path: at("/server/organizations"), for: OPERATOR, shows: "Elsewhere" },
  "/server/people": { path: at("/server/people"), for: OPERATOR, shows: "eve@example.com" },
  "/server/projects": { path: at("/server/projects"), for: OPERATOR, shows: "harness.example.com" },
  "/organizations/*/overview": { path: inAcme("overview"), for: MEMBERS, shows: "Credits left" },
  "/organizations/*/people": { path: inAcme("people"), for: MEMBERS, shows: "noa@example.com" },
  "/organizations/*/groups": { path: inAcme("groups"), for: MEMBERS, shows: "Design" },
  "/organizations/*/usage": { path: inAcme("usage"), for: MEMBERS, shows: "Work" },
  "/organizations/*/settings": { path: inAcme("settings"), for: ADMINS, shows: "Spending" },
  "/organizations/*/products": { path: inAcme("products"), for: ADMINS, shows: "Boards" },
  "/organizations/*/actions": { path: inAcme("actions"), for: ADMINS, shows: "Agent actions" },
  "/organizations/*/activity": { path: inAcme("activity"), for: ADMINS, shows: "Ada" },
};

type Form = Record<string, string | string[]>;
interface Button {
  for: Who[];
  form(c: Cast): Form | Promise<Form>;
  /** Changes nothing here. */
  leaves?: true;
}
const permitted = (c: Cast) => ({
  ...{ project: c.projects.boards.id, principal: `organization:${c.acme}` },
});
const BUTTONS: Record<string, Button> = {
  "/ create": { for: OPERATOR, form: () => ({ name: "New" }) },
  "/agents remove": {
    for: ["mia"],
    form: async (c) => ({ id: (await c.connections())[0] ?? "" }),
  },
  "/agents key": {
    for: MEMBERS,
    form: (c) => ({
      ...{ name: "Mine", project: c.projects.boards.id, organization: c.acme, scope: "read" },
    }),
  },
  "/agents/allow allow": { for: MEMBERS, form: (c) => ({ organization: c.acme, scope: ["read"] }) },
  // Olive has the owner key and no password.
  "/account password": {
    for: ["ada", "mia", "eve"],
    form: () => ({ current: "a long password", password: "another password" }),
  },
  "/account sign-out": { for: SIGNED_IN, form: () => ({}) },
  "/server/organizations credits": {
    for: OPERATOR,
    form: (c) => ({ organization: c.acme, credits: "5", note: "", reference: "again" }),
  },
  "/server/organizations unlimited": { for: OPERATOR, form: (c) => ({ organization: c.acme }) },
  "/server/organizations limited": {
    for: OPERATOR,
    async form(c) {
      const organization = c.acme;
      await c.olive.submit("/server/organizations", "unlimited", { organization });
      return { organization };
    },
  },
  "/server/people remove": { for: OPERATOR, form: (c) => ({ person: c.ids.noa }) },
  "/server/people link": { for: OPERATOR, form: (c) => ({ person: c.ids.noa }) },
  "/server/projects disconnect": {
    for: OPERATOR,
    form: (c) => ({ project: c.projects.sites.id }),
  },
  "/organizations/*/overview leave": { for: MEMBERS, form: () => ({}) },
  "/organizations/*/people invite": {
    for: ADMINS,
    form: () => ({ email: "kim@example.com", role: "member" }),
  },
  "/organizations/*/people role": {
    for: ADMINS,
    form: (c) => ({ person: c.ids.noa, role: "admin" }),
  },
  "/organizations/*/people remove": { for: ADMINS, form: (c) => ({ person: c.ids.noa }) },
  "/organizations/*/people withdraw": { for: ADMINS, form: (c) => ({ id: c.invitation }) },
  "/organizations/*/groups create": { for: ADMINS, form: () => ({ name: "Sales" }) },
  "/organizations/*/groups delete": { for: ADMINS, form: (c) => ({ group: c.group }) },
  "/organizations/*/groups put-in": {
    for: ADMINS,
    form: (c) => ({ group: c.group, person: c.ids.noa }),
  },
  "/organizations/*/groups take-out": {
    for: ADMINS,
    form: (c) => ({ group: c.group, person: c.ids.mia }),
  },
  "/organizations/*/usage buy": {
    ...{ for: ADMINS, form: () => ({ pack: packKey(PACK) }), leaves: true },
  },
  "/organizations/*/settings rename": { for: ADMINS, form: () => ({ name: "Acme Ltd" }) },
  "/organizations/*/settings rules": { for: ADMINS, form: () => ({ public: "yes" }) },
  "/organizations/*/settings limit": { for: ADMINS, form: () => ({ limit: "3" }) },
  "/organizations/*/products permit": {
    for: OPERATOR,
    form: (c) => ({ ...permitted(c), scope: ["read"] }),
  },
  "/organizations/*/products end": { for: OPERATOR, form: permitted },
};

/** Tries are counted, and whoever opens a page stays signed in for longer. */
const contents = () => stored(c.db, ["attempts", "auth_session", "auth_verification"]);
/** Rows that name something of Acme. */
const ofAcme = (rows: Rows) =>
  Object.entries(rows).flatMap(([table, list]) =>
    list
      .map((row) => `${table} ${JSON.stringify(row)}`)
      .filter((text) => [c.acme, c.group, c.invitation, c.ids.noa].some((id) => text.includes(id))),
  );
const split = (name: string) => {
  const [path = "", action = ""] = name.split(" ");
  const view = VIEWS[path];
  if (!view) throw new Error(`no page ${path}`);
  return { path: view.path(c), action };
};
const isRefused = (who: Browser, response: Response) =>
  who === c.stranger
    ? expect(location(response)).toContain("/signin?return=")
    : expect(response.status).toBeGreaterThanOrEqual(400);

test("every page and button is in these tables", () => {
  const places = Object.entries(organizationPages).map(
    ([place, make]) => [`/organizations/*/${place}`, make("org_x")] as const,
  );
  const pages = [...Object.entries(PAGES), ...places];
  expect(Object.keys(VIEWS).sort()).toEqual(pages.map(([path]) => path).sort());
  expect(Object.keys(BUTTONS).sort()).toEqual(
    pages
      .flatMap(([path, { actions = {} }]) => Object.keys(actions).map((a) => `${path} ${a}`))
      .sort(),
  );
});

describe.each(Object.entries(VIEWS))("the page %s", (_, view) => {
  test("opens for whom it is, and for nobody else", async () => {
    const path = view.path(c);
    const before = await contents();
    for (const who of PEOPLE) {
      const response = await c[who].send(path);
      const text = await response.clone().text();
      if (view.for.includes(who)) {
        expect(response.status, who).toBe(200);
        expect(text).toContain(view.shows);
      } else {
        isRefused(c[who], response);
        expect(text, who).not.toContain(view.shows);
      }
    }
    // Looking changes nothing.
    expect(await contents()).toEqual(before);
  });
});

describe.each(Object.entries(BUTTONS))("the button %s", (name, button) => {
  test("works for whom it is, and changes nothing for anybody else", async () => {
    const { path, action } = split(name);
    for (const who of PEOPLE) {
      const form = { do: action, ...(await button.form(c)) };
      const before = await contents();
      const response = await c[who].post(path, form);
      const after = await contents();
      if (button.for.includes(who)) {
        expect(response.status, who).toBeLessThan(400);
        if (!button.leaves) expect(after, who).not.toEqual(before);
      } else {
        isRefused(c[who], response);
        expect(after, who).toEqual(before);
      }
      await c.reset();
    }
  });

  test("cannot be pressed by a page elsewhere, or for another organization", async () => {
    const { path, action } = split(name);
    const [who = "olive"] = button.for;
    const form = { do: action, ...(await button.form(c)) };
    const before = await contents();
    for (const origin of [null, "null", "https://evil.example", "http://localhost:8789"])
      expect((await c[who].post(path, form, origin)).status, `${origin}`).toBe(403);
    expect(await contents()).toEqual(before);
    // Eve runs another organization, and knows every id of this one.
    await c.eve.post(path.replace(c.acme, c.elsewhere), form);
    if (path.includes(c.acme)) expect(ofAcme(await contents())).toEqual(ofAcme(before));
  });
});

test("a button that no page has does nothing", async () => {
  const before = await contents();
  for (const { path } of Object.values(VIEWS)) {
    const response = await c.olive.post(path(c), { do: "constructor" });
    expect([400, 405]).toContain(response.status);
  }
  expect(await contents()).toEqual(before);
});
