import type { OperatorApi, OperatorOperation } from "@agent-access/client";
import { expect, test } from "vitest";
import {
  type Browser,
  connectAgent,
  idOf,
  join,
  OWNER_KEY,
  organization,
  signInTo,
  World,
} from "./support.ts";

const boards = {
  name: "Boards",
  url: "https://boards.example.com",
  callback: "https://boards.example.com/access/callback",
  resource: "https://boards.example.com/mcp",
  scopes: ["read" as const, "write" as const, "publish" as const],
};
const send = (world: World, name: string, input: unknown, key = OWNER_KEY) =>
  world.fetch(`/v1/operator/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify(input),
  });
async function call<Name extends OperatorOperation>(
  world: World,
  name: Name,
  input: OperatorApi[Name]["input"],
): Promise<OperatorApi[Name]["output"]> {
  const response = await send(world, name, input);
  const body = await response.json();
  if (!response.ok) throw new Error((body as { error: { message: string } }).error.message);
  return body as OperatorApi[Name]["output"];
}
const projectOf = ({ id, secret }: { id: string; secret: string }) => ({
  ...{ id, secret, origin: boards.url },
  ...{ callback: boards.callback, resource: boards.resource },
});

test("a new server is set up without opening a page", async () => {
  const world = await World.start();
  expect(await call(world, "server", {})).toEqual({
    ...{
      url: world.config.appOrigin,
      operator: null,
      organizations: [],
      projects: [],
      permits: [],
    },
  });
  await expect(call(world, "organization", { name: "Harbour" })).rejects.toThrow("Nobody runs");
  const olive = { name: "Olive Owner", email: "olive@example.com" };
  expect(await call(world, "begin", olive)).toEqual(olive);
  // Whoever runs it stays that, whatever a second setup says.
  expect(await call(world, "begin", { name: "Eve", email: "eve@example.com" })).toEqual(olive);

  const { id: harbour } = await call(world, "organization", { name: "Harbour" });
  const made = await call(world, "connect", boards);
  const { url } = await call(world, "invite", {
    ...{ organization: harbour, email: "mia@example.com", role: "member" },
  });
  expect(url).toContain("/invitations/");
  expect(await call(world, "server", {})).toMatchObject({
    operator: olive,
    organizations: [{ id: harbour, name: "Harbour" }],
    projects: [{ id: made.id, ...boards, url: `${boards.url}/` }],
  });
  const browser = await world.operator();
  expect((await signInTo(browser, projectOf(made))).claims).toMatchObject({ aud: made.id });
});

test("only the owner key opens it, and guessing ends", async () => {
  const world = await World.start();
  const olive = await world.operator();
  for (const key of ["", "wrong", `${OWNER_KEY}x`])
    expect((await send(world, "server", {}, key)).status).toBe(401);
  // The cookie of whoever runs the server is not enough: a page elsewhere could send it.
  const withCookie = await olive.send("/v1/operator/server", { method: "POST", body: "{}" });
  expect(withCookie.status).toBe(401);
  // Not a project either.
  const { id, secret } = await call(world, "connect", boards);
  const asProject = await world.ask({ id, secret }, "operator/server", {});
  expect(asProject.status).toBe(401);

  for (let count = 0; count < 20; count++) await send(world, "server", {}, "wrong");
  expect((await send(world, "server", {})).status).toBe(429);
  world.ports.clock = new Date(world.ports.clock.getTime() + 16 * 60_000);
  expect((await send(world, "server", {})).status).toBe(200);
});

test("setting up asks often, and is not taken for guessing", async () => {
  const world = await World.start();
  for (let count = 0; count < 30; count++)
    expect((await send(world, "server", {})).status).toBe(200);
});

test("says what is wrong with what it was sent", async () => {
  const world = await World.start();
  await world.operator();
  const refused = async (input: object) => {
    const response = await send(world, "connect", input);
    return [response.status, ((await response.json()) as { error: object }).error];
  };
  expect(await refused({ ...boards, url: "http://far.example.com" })).toMatchObject([
    400,
    { message: "Its address must be a full https:// address." },
  ]);
  expect(await refused({ ...boards, callback: "https://evil.example/cb" })).toMatchObject([
    400,
    { message: expect.stringContaining("same host") },
  ]);
  expect((await refused({ ...boards, scopes: ["everything"] }))[0]).toBe(400);
  expect((await send(world, "connect", boards)).status).toBe(200);
  expect(await refused(boards)).toMatchObject([409, { code: "conflict" }]);
  expect((await send(world, "nothing", {})).status).toBe(404);
  expect((await send(world, "secret", { id: "project_x" })).status).toBe(404);
  expect((await world.fetch("/v1/operator/server")).status).toBe(405);
});

test("an address for agents that Kit would refuse is refused here, and one from before stays", async () => {
  const { world, project } = await connected();
  const other = { ...boards, name: "Other" };
  for (const resource of [
    ...["https://o.example.com/mcp?team=acme", "https://o.example.com/mcp#a"],
    ...["https://u:p@o.example.com/mcp", "https://u@o.example.com/mcp"],
    ...["http://tables.localhost:3000/mcp", "http://o.example.com/mcp", "ftp://localhost/mcp"],
  ])
    await expect(call(world, "connect", { ...other, resource }), resource).rejects.toThrow(
      "Its MCP address must be written like https://tables.example.com/mcp",
    );
  for (const [at, host] of ["localhost:1", "127.0.0.1:1", "[::1]:1"].entries())
    await call(world, "connect", { ...other, name: `L${at}`, resource: `http://${host}/mcp` });

  const old = "http://boards.localhost:3000/mcp?team=acme";
  await world.ports.db.batch([
    { sql: "UPDATE projects SET resource = ? WHERE id = ?", params: [old, project.id] },
    {
      sql: "UPDATE auth_oauth_resource SET identifier = ? WHERE identifier = ?",
      params: [old, boards.resource],
    },
  ]);
  await call(world, "update", { ...boards, id: project.id, name: "Drawings", resource: old });
  const { projects } = await call(world, "server", {});
  expect(projects.find(({ id }) => id === project.id)).toMatchObject({
    ...{ name: "Drawings", resource: old },
  });
});

test.each(["kit", "open", "cut", "comment", "start", "render", "inspect", "load"])(
  "no product takes the handle %s, because tools have such names already",
  async (handle) => {
    const { world, project } = await connected();
    const other = { ...boards, name: handle, resource: "https://o.example.com/mcp" };
    await expect(call(world, "connect", { ...other, handle })).rejects.toThrow(handle);
    await call(world, "connect", other);
    const all = async () => (await call(world, "server", {})).projects.map((one) => one.handle);
    expect(await all()).toHaveLength(2);
    expect(await all()).not.toContain(handle);
    // Whoever has it from before keeps it.
    const row = {
      sql: "UPDATE projects SET handle = ? WHERE id = ?",
      params: [handle, project.id],
    };
    await world.ports.db.batch([row]);
    await call(world, "update", { ...boards, id: project.id, handle });
    await call(world, "update", { ...boards, id: project.id });
    expect(await all()).toContain(handle);
  },
);

async function connected() {
  const world = await World.start();
  const olive = await world.operator();
  const id = await organization(olive, "Harbour");
  const project = projectOf(await call(world, "connect", boards));
  const mia: Browser = await join(olive, id, { name: "Mia", email: "mia@example.com" });
  const person = await idOf(mia, project);
  return { world, id, project, mia, person };
}

test("a new secret works at once, the one before does not, and nobody is signed out", async () => {
  const { world, id, project, mia, person } = await connected();
  const agent = await connectAgent(mia, project, id);
  const { secret } = await call(world, "secret", { id: project.id });
  expect((await world.ask(project, "identity", { person })).status).toBe(401);
  const now = { ...project, secret };
  expect((await world.call(now, "identity", { person })).person.name).toBe("Mia");
  expect((await signInTo(mia, now)).claims).toMatchObject({ sub: person });
  await expect(signInTo(mia, project)).rejects.toThrow();
  expect((await world.call(now, "agent", { token: agent.access_token })).person.id).toBe(person);
});

test("a project that offers less leaves its agents connected, and lets them do less", async () => {
  const { world, id, project, mia } = await connected();
  const agent = await connectAgent(mia, project, id, ["read", "write", "publish"]);
  const token = agent.access_token;
  expect((await world.call(project, "agent", { token })).scopes).toContain("publish");
  await call(world, "update", { ...boards, id: project.id, name: "Drawings", scopes: ["read"] });
  expect((await world.call(project, "agent", { token })).scopes).toEqual(["read"]);
  expect((await call(world, "server", {})).projects).toMatchObject([{ name: "Drawings" }]);
});

test("a project that moves takes people to its new address only", async () => {
  const { world, id, project, mia } = await connected();
  const agent = await connectAgent(mia, project, id);
  const moved = {
    ...{ name: "Boards", scopes: boards.scopes, url: "https://new.example.com" },
    callback: "https://new.example.com/access/callback",
    resource: "https://new.example.com/mcp",
  };
  await call(world, "update", { id: project.id, ...moved });
  await expect(signInTo(mia, project)).rejects.toThrow("/signin/error");
  const now = { ...project, ...moved, origin: moved.url };
  expect((await signInTo(mia, now)).claims).toMatchObject({ aud: project.id });
  // Its token was for the old address.
  const old = await world.ask(project, "agent", { token: agent.access_token });
  expect(old.status).toBe(404);
  const again = await connectAgent(mia, now, id);
  expect((await world.call(now, "agent", { token: again.access_token })).person.name).toBe("Mia");

  // Without an address for agents, and with one again.
  await call(world, "update", { id: project.id, ...moved, resource: null, scopes: [] });
  expect((await call(world, "server", {})).projects[0]?.resource).toBeNull();
  await call(world, "update", { id: project.id, ...moved });
  const third = await connectAgent(mia, now, id);
  expect((await world.call(now, "agent", { token: third.access_token })).person.name).toBe("Mia");
});

test("two projects cannot end up with one address for agents", async () => {
  const { world, project } = await connected();
  const other = { ...boards, resource: "https://boards.example.com/other" };
  const { id } = await call(world, "connect", other);
  await expect(call(world, "update", { id, ...boards })).rejects.toThrow("Another project");
  await call(world, "disconnect", { id: project.id });
  await call(world, "update", { id, ...boards });
  expect((await call(world, "server", {})).projects).toHaveLength(1);
});
