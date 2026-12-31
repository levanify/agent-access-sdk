/**
 * An address has one spelling. A guard that looks at the path must never see another one than the code
 * behind it, so anything else is no address at all: `/V1/identity`, `/agents/`, `//agents`.
 */
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { OPERATIONS } from "../src/api.ts";
import { createAuth } from "../src/auth/index.ts";
import { PLACES } from "../src/index.ts";
import { OPERATIONS as OPERATOR_OPERATIONS, OPERATOR_PATH } from "../src/operator.ts";
import { PAGES } from "../src/portal/index.tsx";
import { organizationPages } from "../src/portal/organization.tsx";
import { type Cast, cast } from "./cast.ts";
import { OWNER_KEY } from "./support.ts";

let c: Cast;
let paths: string[];
beforeAll(async () => {
  c = await cast();
  const { ports, config } = c.world;
  paths = [
    ...Object.keys(PLACES),
    ...Object.keys(OPERATIONS).map((name) => `/v1/${name}`),
    ...Object.keys(OPERATOR_OPERATIONS).map((name) => OPERATOR_PATH + name),
    ...Object.keys(createAuth({ ports, config }).routes).map((path) => path.replace("*", "token")),
    ...Object.keys(PAGES).filter((path) => path !== "/"),
    ...Object.keys(organizationPages).map((place) => `/organizations/${c.acme}/${place}`),
  ];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => void vi.restoreAllMocks());

const first = (path: string) => path.charAt(1);
const coded = (text: string) => `%${text.charCodeAt(0).toString(16)}`;
/** Each gives another path to `new URL`, which is what the server looks at. */
const SPELLINGS: Record<string, (path: string) => string> = {
  "in capitals": (path) => path.toUpperCase(),
  "one capital": (path) => `/${first(path).toUpperCase()}${path.slice(2)}`,
  "two slashes at the start": (path) => `/${path}`,
  "two slashes at the end": (path) => path.replace(/\/([^/]*)$/, "//$1"),
  "a slash after it": (path) => `${path}/`,
  "a letter as a code": (path) => `/${coded(first(path))}${path.slice(2)}`,
  "a slash as a code": (path) => path.replace(/(.)\/([^/]*)$/, "$1%2F$2"),
  "a semicolon": (path) => `${path};x=1`,
  "a semicolon after the first part": (path) => path.replace(/^(\/[^/]+)/, "$1;x"),
  "a dot": (path) => `${path}.`,
  "an ending": (path) => `${path}.json`,
  "a space": (path) => `${path}%20`,
  "a zero": (path) => `${path}%00`,
  "a star": (path) => path.replace(/[^/]+$/, "**"),
};
/** What follows is anything in these: a token, or the id of a provider. */
const takesAnything = (path: string) => path.endsWith("/token") && path !== "/oauth2/token";

/** With every right there is, so that nothing but the address can be the reason. */
const ask = async (path: string, method: "GET" | "POST") => {
  const { boards } = c.projects;
  const authorization = path.toLowerCase().includes("operator")
    ? `Bearer ${OWNER_KEY}`
    : `Basic ${btoa(`${boards.id}:${boards.secret}`)}`;
  const { origin } = new URL(c.world.config.appOrigin);
  const response = await c.olive.send(origin + path, {
    ...{ method, headers: { authorization, origin } },
    ...(method === "POST" && { body: "{}" }),
  });
  return { status: response.status, text: await response.text() };
};

test("another spelling of an address is no address", async () => {
  const wrong: string[] = [];
  for (const path of paths)
    for (const [name, spell] of Object.entries(SPELLINGS)) {
      const other = spell(path);
      if (other === path || takesAnything(path)) continue;
      for (const method of ["GET", "POST"] as const) {
        const { status, text } = await ask(other, method);
        // As the API below `/v1/`, as an organization that is not there, or as no page.
        const says = other.startsWith("/v1/")
          ? "There is no such address"
          : name === "a slash as a code" && other.startsWith("/organizations/")
            ? "There is no such organization, or you are not in it"
            : "There is no page at this address";
        if (status !== 404 || !text.includes(says))
          wrong.push(`${status} ${method} ${other}: ${name}`);
      }
    }
  expect(wrong).toEqual([]);
});

test("where the last part is a token, only that part is free", async () => {
  for (const path of paths.filter(takesAnything))
    for (const name of [
      "one capital",
      "two slashes at the start",
      "a slash after it",
      "a letter as a code",
      "a slash as a code",
      "a semicolon after the first part",
    ] as const) {
      const other = SPELLINGS[name]?.(path) ?? "";
      expect((await ask(other, "GET")).status, `${other}: ${name}`).toBe(404);
    }
});

test("what a browser makes the same address is the same address", async () => {
  for (const path of paths) {
    const right = await ask(path, "GET");
    for (const other of [`/x/..${path}`, `/.${path}`, `/%2e${path}`, `/x/%2E%2e${path}`]) {
      expect(new URL(other, c.world.config.appOrigin).pathname).toBe(path);
      expect((await ask(other, "GET")).status, other).toBe(right.status);
    }
  }
});

test("another spelling of an organization is not that organization", async () => {
  const { olive, mia, acme } = c;
  for (const person of [olive, mia]) {
    expect((await person.send(`/organizations/${acme}/people`)).status).toBe(200);
    for (const other of [
      acme.toUpperCase(),
      `${acme};x`,
      `${acme}%20`,
      `${acme}.`,
      `%6f${acme.slice(1)}`,
    ]) {
      const answer = await person.send(`/organizations/${other}/people`);
      expect([403, 404], other).toContain(answer.status);
      expect(await answer.text()).not.toContain("noa@example.com");
    }
  }
});
