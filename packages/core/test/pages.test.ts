/** Every page and every button of the portal, for everybody who could be there. */
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { packKey } from "../src/payments.ts";
import { PAGES } from "../src/portal/index.tsx";
import { organizationPages } from "../src/portal/organization.tsx";
import { allowPage, type Cast, cast, PACK, type Rows, stored } from "./cast.ts";
import { acceptAsNew, Browser, location, organization, shown } from "./support.ts";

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
  /** What is different afterwards, seen from somewhere else. `text` is the page that came back. */
  proof(c: Cast, who: Who, response: Response, text: string): Promise<void>;
  /** Changes nothing here. */
  leaves?: true;
}
const permitted = (c: Cast) => ({
  ...{ project: c.projects.boards.id, principal: `organization:${c.acme}` },
});
const identity = (c: Cast, who: keyof Cast["ids"]) =>
  c.world.call(c.projects.boards, "identity", { person: c.ids[who] });
const reserve = (c: Cast, credits: number) =>
  c.world.call(c.projects.boards, "reserve", {
    ...{ organization: c.acme, person: c.ids.noa, reference: "proof", what: "Work" },
    ...{ credits, minutes: 1 },
  });
const inKit = async (c: Cast) =>
  (await c.world.call(c.projects.kit, "products", { token: c.inKit.access_token })).map(
    ({ handle, scopes }) => [handle, scopes],
  );
const signIn = async (c: Cast, who: string, password: string) =>
  (await new Browser(c.world).post("/signin", { email: `${who}@example.com`, password })).status;

const BUTTONS: Record<string, Button> = {
  "/ create": {
    ...{ for: OPERATOR, form: () => ({ name: "New" }) },
    proof: async (c) => expect(await c.olive.page("/")).toContain("<strong>New</strong>"),
  },
  "/agents remove": {
    for: ["mia"],
    form: async (c) => ({ id: (await c.connections())[0] ?? "" }),
    proof: async (c) => expect(await c.connections()).toHaveLength(3),
  },
  "/agents key": {
    for: MEMBERS,
    form: (c) => ({
      ...{ name: "Mine", project: c.projects.boards.id, organization: c.acme, scope: "read" },
    }),
    async proof(c, who, _, text) {
      const agent = await c.world.call(c.projects.boards, "agent", { token: shown(text) });
      expect(agent).toMatchObject({ person: { id: c.ids[who as "mia"] }, scopes: ["read"] });
    },
  },
  "/agents/allow allow": {
    for: MEMBERS,
    form: (c) => ({ organization: c.acme, scope: ["read"] }),
    async proof(c, who) {
      const { harness, boards } = c.projects;
      const asked = { person: c.ids[who as "mia"], resource: boards.resource };
      const { token } = await c.world.call(harness, "pass", asked);
      expect((await c.world.call(boards, "agent", { token })).scopes).toEqual(["read"]);
    },
  },
  // Olive has the owner key and no password.
  "/account password": {
    for: ["ada", "mia", "eve"],
    form: () => ({ current: "a long password", password: "another password" }),
    async proof(c, who) {
      expect(await signIn(c, who, "another password")).toBe(303);
      expect(await signIn(c, who, "a long password")).toBe(403);
    },
  },
  "/account sign-out": {
    ...{ for: SIGNED_IN, form: () => ({}) },
    proof: async (c, who) => isRefused(c.stranger, await c[who].send("/account")),
  },
  "/server/organizations credits": {
    for: OPERATOR,
    form: (c) => ({ organization: c.acme, credits: "5", note: "", reference: "again" }),
    proof: async (c) => expect(await reserve(c, 1)).toMatchObject({ available: 99 }),
  },
  "/server/organizations unlimited": {
    ...{ for: OPERATOR, form: (c) => ({ organization: c.acme }) },
    proof: async (c) => expect(await reserve(c, 1000)).toMatchObject({ available: null }),
  },
  "/server/organizations limited": {
    for: OPERATOR,
    async form(c) {
      const organization = c.acme;
      await c.olive.submit("/server/organizations", "unlimited", { organization });
      return { organization };
    },
    proof: async (c) => expect(reserve(c, 1000)).rejects.toThrow("no_credits"),
  },
  "/server/people remove": {
    ...{ for: OPERATOR, form: (c) => ({ person: c.ids.noa }) },
    proof: async (c) => expect(identity(c, "noa")).rejects.toThrow("not_found"),
  },
  "/server/people link": {
    ...{ for: OPERATOR, form: (c) => ({ person: c.ids.noa }) },
    async proof(c, _, __, text) {
      const answer = await new Browser(c.world).post(shown(text), { password: "chosen again" });
      expect(answer.status).toBe(303);
      expect(await signIn(c, "noa", "chosen again")).toBe(303);
    },
  },
  "/server/projects disconnect": {
    ...{ for: OPERATOR, form: (c) => ({ project: c.projects.sites.id }) },
    async proof(c) {
      const answer = await c.world.ask(c.projects.sites, "describe", { principals: [] });
      expect(answer.status).toBe(401);
    },
  },
  "/server/projects standard": {
    ...{ for: OPERATOR, form: (c) => ({ project: c.projects.boards.id, scope: ["read"] }) },
    async proof(c) {
      const id = await organization(c.olive, "New");
      expect(await c.olive.page(`/organizations/${id}/products`)).toContain("<td>read</td>");
      expect(await c.olive.page(`/organizations/${c.elsewhere}/products`)).toContain("None yet");
    },
  },
  "/server/projects end": {
    for: OPERATOR,
    async form(c) {
      const project = c.projects.boards.id;
      const all = { project, scope: ["read"], existing: "yes" };
      await c.olive.submit("/server/projects", "standard", all);
      return { project };
    },
    async proof(c) {
      const id = await organization(c.olive, "New");
      expect(await c.olive.page(`/organizations/${id}/products`)).toContain("None yet");
      // It was given to those that were there, and they keep it.
      expect(await c.olive.page(`/organizations/${c.elsewhere}/products`)).toContain("Boards</th>");
    },
  },
  "/organizations/*/overview leave": {
    ...{ for: MEMBERS, form: () => ({}) },
    proof: async (c, who) =>
      expect((await identity(c, who as "mia")).principals.join()).not.toContain(c.acme),
  },
  "/organizations/*/people invite": {
    ...{ for: ADMINS, form: () => ({ email: "kim@example.com", role: "member" }) },
    async proof(c, _, __, text) {
      const kim = await acceptAsNew(c.world, shown(text), "Kim");
      expect(await kim.page("/")).toContain("<strong>Acme</strong>");
    },
  },
  "/organizations/*/people role": {
    ...{ for: ADMINS, form: (c) => ({ person: c.ids.noa, role: "admin" }) },
    proof: async (c) =>
      expect((await identity(c, "noa")).organizations).toMatchObject([{ role: "admin" }]),
  },
  "/organizations/*/people remove": {
    ...{ for: ADMINS, form: (c) => ({ person: c.ids.noa }) },
    proof: async (c) => expect((await identity(c, "noa")).organizations).toEqual([]),
  },
  "/organizations/*/people withdraw": {
    ...{ for: ADMINS, form: (c) => ({ id: c.invitation }) },
    proof: async (c) => expect((await c.stranger.send(c.link)).status).toBe(404),
  },
  "/organizations/*/groups create": {
    ...{ for: ADMINS, form: () => ({ name: "Sales" }) },
    proof: async (c) =>
      expect(await c.olive.page(`/organizations/${c.acme}/groups`)).toContain("Sales"),
  },
  "/organizations/*/groups delete": {
    ...{ for: ADMINS, form: (c) => ({ group: c.group }) },
    proof: async (c) =>
      expect((await identity(c, "mia")).principals.join()).not.toContain("group:"),
  },
  "/organizations/*/groups put-in": {
    ...{ for: ADMINS, form: (c) => ({ group: c.group, person: c.ids.noa }) },
    proof: async (c) => expect((await identity(c, "noa")).principals).toContain(`group:${c.group}`),
  },
  "/organizations/*/groups take-out": {
    ...{ for: ADMINS, form: (c) => ({ group: c.group, person: c.ids.mia }) },
    proof: async (c) =>
      expect((await identity(c, "mia")).principals.join()).not.toContain("group:"),
  },
  "/organizations/*/usage buy": {
    ...{ for: ADMINS, form: () => ({ pack: packKey(PACK) }), leaves: true },
    proof: async (_, __, response) =>
      expect(location(response)).toBe("https://checkout.stripe.com/c/1"),
  },
  "/organizations/*/settings rename": {
    ...{ for: ADMINS, form: () => ({ name: "Acme Ltd" }) },
    proof: async (c) =>
      expect((await identity(c, "mia")).organizations).toMatchObject([{ name: "Acme Ltd" }]),
  },
  "/organizations/*/settings rules": {
    ...{ for: ADMINS, form: () => ({ public: "yes" }) },
    proof: async (c) =>
      expect(await c.world.call(c.projects.boards, "rules", { organization: c.acme })).toEqual({
        shareOutside: false,
        sharePublicly: true,
      }),
  },
  "/organizations/*/settings limit": {
    ...{ for: ADMINS, form: () => ({ limit: "3" }) },
    proof: async (c) => expect(reserve(c, 4)).rejects.toThrow("over_limit"),
  },
  "/organizations/*/products permit": {
    ...{ for: OPERATOR, form: (c) => ({ ...permitted(c), scope: ["read"] }) },
    proof: async (c) => expect((await inKit(c))[0]).toEqual(["boards", ["read"]]),
  },
  "/organizations/*/products end": {
    ...{ for: OPERATOR, form: permitted },
    proof: async (c) => expect(await inKit(c)).toEqual([["sites", ["read", "write"]]]),
  },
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
        await button.proof(c, who, response, await response.clone().text());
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
