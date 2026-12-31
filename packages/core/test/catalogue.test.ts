/** catalogue.json names everything that others use, and here that is compared with what there really is. */
import { expect, test, vi } from "vitest";
import catalogue from "../../../catalogue.json" with { type: "json" };
import { COMMANDS } from "../../cli/src/commands.ts";
import * as cli from "../../cli/src/index.ts";
import * as effect from "../../client/src/effect/index.ts";
import * as effectTesting from "../../client/src/effect/testing.ts";
import * as client from "../../client/src/index.ts";
import * as testing from "../../client/src/testing.ts";
import { OPERATIONS } from "../src/api.ts";
import { createAuth } from "../src/auth/index.ts";
import { PLACES } from "../src/index.ts";
import { OPERATIONS as OPERATOR_OPERATIONS, OPERATOR_PATH } from "../src/operator.ts";
import { PAGES } from "../src/portal/index.tsx";
import { organizationPages } from "../src/portal/organization.tsx";
import { World } from "./support.ts";

const keys = (part: object) => Object.keys(part).sort();

test("every address, page, button, function and command is in the catalogue", async () => {
  const company = {
    ...{ id: "company", label: "Contoso", issuer: "https://company.example" },
    ...{ clientId: "us", clientSecret: "s" },
  };
  // Some addresses are there only with a provider, and some only without.
  const routes = [];
  for (const settings of [{ mail: true }, { providers: [company] }]) {
    const { ports, config } = await World.start(settings);
    routes.push(...Object.entries(createAuth({ ports, config }).routes));
  }
  const pages = [
    ...Object.entries(PAGES),
    ...Object.entries(organizationPages).map(
      ([place, make]) => [`/organizations/*/${place}`, make("org_x")] as const,
    ),
  ];
  const endpoints = [
    ...Object.keys(OPERATIONS).map((name) => `POST /v1/${name}`),
    ...Object.keys(OPERATOR_OPERATIONS).map((name) => `POST ${OPERATOR_PATH}${name}`),
    ...Object.keys(PLACES).map((path) => `${path === "/payments/stripe" ? "POST" : "GET"} ${path}`),
    ...routes.flatMap(([path, { GET, POST }]) => [
      ...(GET ? [`GET ${path}`] : []),
      ...(POST ? [`POST ${path}`] : []),
    ]),
    ...pages.flatMap(([path, { actions = {} }]) => [
      `GET ${path}`,
      ...Object.keys(actions).map((action) => `POST ${path} ${action}`),
    ]),
  ];

  expect(keys(catalogue.endpoints)).toEqual([...new Set(endpoints)].sort());

  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("customElements", { define() {}, get() {} });
  const element = await import("../../client/src/share-element.ts");
  vi.unstubAllGlobals();
  const functions = Object.entries({
    "@agent-access/client": client,
    "@agent-access/client/testing": testing,
    "@agent-access/client/effect": effect,
    "@agent-access/client/effect/testing": effectTesting,
    "@agent-access/client/share-element": element,
    "@agent-access/cli": cli,
  }).flatMap(([from, all]) => Object.keys(all).map((name) => `${from} ${name}`));
  expect(keys(catalogue.functions)).toEqual(functions.sort());
  expect(keys(catalogue.commands)).toEqual(keys(COMMANDS).map((name) => `agent-access ${name}`));
});
