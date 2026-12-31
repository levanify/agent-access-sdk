import { expect, test } from "vitest";
import { connectAccess } from "../src/access.ts";
import { createAgents } from "../src/agents.ts";
import type { AgentIdentity } from "../src/index.ts";

const resource = "https://boards.example.com/mcp";
const known: AgentIdentity = {
  ...{ agent: { id: "agent_1", name: "Claude" }, scopes: ["read"], organization: null },
  person: { id: "usr_1", name: "Mia", email: "mia@example.com", confirmed: true },
  ...{ organizations: [], principals: ["person:usr_1"], signedOutAt: null },
};
function start(at = resource) {
  const world = { status: 200, asked: 0 };
  const settings = { url: "https://access.example.com", id: "project_a", secret: "s" };
  const access = connectAccess(settings, {
    fetch: async () => {
      world.asked++;
      if (world.status === 200) return Response.json(known);
      const code = { 404: "not_found", 400: "invalid", 401: "unauthorized" }[world.status];
      const error = { code: code ?? "upstream", message: "No." };
      return Response.json({ error }, { status: world.status });
    },
  });
  return { world, agents: createAgents({ access, resource: at, scopes: ["read", "write"] }) };
}
const ask = (path: string, authorization = "") =>
  new Request(`https://boards.example.com${path}`, { headers: { authorization } });

test("an agent without a token learns where to get one, for the address that it asked", async () => {
  const { world, agents } = start();
  for (const [path, document] of [
    ["/mcp", "/.well-known/oauth-protected-resource/mcp"],
    ["/mcp/", "/.well-known/oauth-protected-resource/mcp"],
    ["/mcp/acme", "/.well-known/oauth-protected-resource/mcp/acme"],
  ] as const) {
    const answer = (await agents.who(ask(path))) as Response;
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="https://boards.example.com${document}", scope="read write"`,
    );
    const found = agents.metadata(ask(document));
    // Agents that run in a page read it from there.
    expect(found?.headers.get("access-control-allow-origin")).toBe("*");
    expect(await found?.json()).toEqual({
      resource: `https://boards.example.com${path.replace(/\/$/, "")}`,
      authorization_servers: ["https://access.example.com"],
      scopes_supported: ["read", "write"],
      bearer_methods_supported: ["header"],
    });
  }
  expect(world.asked).toBe(0);
  for (const other of ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/x"])
    expect(agents.metadata(ask(other)), other).toBeNull();
  expect(agents.metadata(ask("/.well-known/oauth-protected-resource/mcpx"))).toBeNull();
});

test("a product whose agents come to its first page is found too", async () => {
  const { agents } = start("https://boards.example.com/");
  const answer = agents.metadata(ask("/.well-known/oauth-protected-resource"));
  expect(await answer?.json()).toMatchObject({ resource: "https://boards.example.com/" });
});

test("only a token that is not valid any more makes an agent sign in again", async () => {
  const { world, agents } = start();
  expect(await agents.who(ask("/mcp", "Bearer good"))).toEqual(known);
  for (const status of [404, 400]) {
    world.status = status;
    const answer = (await agents.who(ask("/mcp", `Bearer old${status}`))) as Response;
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toContain('error="invalid_token"');
  }
  // Ours to repair. Everybody would have to connect again otherwise.
  for (const status of [401, 500]) {
    world.status = status;
    await expect(agents.who(ask("/mcp", `Bearer kept${status}`))).rejects.toThrow();
  }
});
