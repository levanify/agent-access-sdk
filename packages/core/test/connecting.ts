/** What the operator does while others do something at the same moment. Part of `conformance.ts`. */
import { expect, test } from "vitest";
import { OWNER_KEY, type World } from "./support.ts";

export function connecting(open: () => World) {
  test("an organization that is made while a product becomes standard gets it, and once", async () => {
    const world = open();
    const products: string[] = [];
    for (const at of [1, 2, 3, 4]) products.push((await world.project(`Notes${at}`)).id);
    let done = false;
    const making = [1, 2, 3, 4].map(async () => {
      while (!done) await world.operate("organization", { name: "At once" });
    });
    try {
      for (const project of products)
        await world.operate("standard", { project, scopes: ["read"], existing: true });
    } finally {
      done = true;
      await Promise.all(making);
    }
    const { permits, organizations } = (await world.operate("server", {})) as {
      permits: { project: string; principal: string }[];
      organizations: { id: string }[];
    };
    const all = organizations.map(({ id }) => `organization:${id}`).sort();
    for (const id of products) {
      const has = permits.filter(({ project }) => project === id);
      expect(has.map(({ principal }) => principal).sort()).toEqual(all);
      await world.operate("disconnect", { id });
    }
  });

  test("a product that is connected several times at one moment is there once", async () => {
    const world = open();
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
}
