import type { Added, Listed, Sharing } from "@agent-access/client";
import {
  Client,
  type OAuthClientInformationMixed,
  type OAuthTokens,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  AGENT_CALLBACK,
  acceptAsNew,
  Browser,
  connectAgent,
  idOf,
  join,
  location,
  organization,
} from "../../../packages/core/test/support.ts";
import { ORIGIN, start } from "./support.ts";

/** Olive runs the server and owns a note in Harbour. Mia is her colleague. */
async function harbour(options: Parameters<typeof start>[0] = {}) {
  const all = await start(options);
  const id = await organization(all.olive, "Harbour");
  const mia = await join(all.olive, id, { name: "Mia", email: "mia@example.com" });
  const owner = all.visitor(all.olive);
  await owner.open("/");
  const note = await owner.note(id);
  const colleague = all.visitor(mia);
  await colleague.open("/");
  const member = `member:${id}:${await idOf(mia, all.project)}`;
  return { ...all, id, mia, owner, note, path: `/notes/${note}`, colleague, member };
}

test("signing in goes through Agent Access and comes back to the page that was asked for", async () => {
  const { visitor, olive, owner, path } = await harbour();
  const page = await visitor(olive).open(path);
  expect(page).toMatchObject({ url: ORIGIN + path, status: 200 });
  expect(page.text).toContain("Olive Owner");
  const [cookie = ""] = (await owner.send("/access/signin")).headers.getSetCookie();
  expect(cookie).toMatch(
    /^__Host-project_\w+-attempt=.+; Path=\/; HttpOnly; SameSite=Lax; .*Secure$/,
  );

  // Somebody who is not signed in there either ends up on its sign-in page.
  expect((await visitor(new Browser(olive.world)).open("/")).url).toContain("/signin?return=");
  for (const to of ["https://evil.example/", "//evil.example", "/\\evil.example", "/access/signin"])
    expect((await owner.open(`/access/signin?return=${encodeURIComponent(to)}`)).url).toBe(
      `${ORIGIN}/`,
    );
});

test("nobody can be signed in as somebody else with a link, a changed cookie or a reused answer", async () => {
  const { visitor, olive, mia, colleague } = await harbour();
  // Mia starts signing in and sends Olive the address that would finish it.
  const start = location(await colleague.send("/access/signin"));
  const answer = location(await mia.send(start));
  expect(answer).toContain(`${ORIGIN}/access/callback?code=`);
  const victim = visitor(olive);
  const refused = await victim.send(answer);
  expect(refused.status).toBe(400);
  expect(victim.cookies.size).toBe(0);
  expect((await colleague.send(answer)).status).toBe(303);
  expect((await colleague.send(answer)).status).toBe(303);

  const [name = "", value = ""] = [...colleague.cookies].find(([key]) => /session/.test(key)) ?? [];
  const [body = "", signature] = value.split(".");
  const forged = btoa(atob(body).replace(/"person":"\w+"/, '"person":"usr_other"'));
  for (const wrong of [`${forged}.${signature}`, `${body}.`, body, "x.y", `${value}.x`.slice(1)]) {
    const eve = visitor();
    eve.cookies.set(name, wrong);
    expect((await eve.send("/")).status, wrong.slice(-20)).toBe(303);
  }
  // A cookie for one purpose is no good for the other.
  await colleague.send("/access/signin");
  const attempt = [...colleague.cookies].find(([key]) => /attempt/.test(key))?.[1] ?? "";
  const eve = visitor();
  eve.cookies.set(name, attempt);
  expect((await eve.send("/")).status).toBe(303);
});

test("signing out works for one project, and signing out everywhere for all", async () => {
  const { colleague, mia, wait } = await harbour();
  expect((await colleague.post("/access/signout", {}, "https://evil.example")).status).toBe(403);
  expect((await colleague.send("/")).status).toBe(200);
  await colleague.post("/access/signout", {});
  expect((await colleague.send("/")).status).toBe(303);
  await colleague.open("/");
  expect((await colleague.send("/")).status).toBe(200);
  await mia.post("/account", { do: "sign-out" });
  wait(1);
  expect((await colleague.send("/")).status).toBe(303);
  // And not again after signing in, though the sign-out is remembered.
  await mia.post("/signin", { email: "mia@example.com", password: "a long password" });
  expect((await colleague.open("/")).url).toBe(`${ORIGIN}/`);
  wait(5);
  expect((await colleague.send("/")).status).toBe(200);
});

test("a colleague is found, let in, given more, and taken off again", async () => {
  const { owner, colleague, note, path, member } = await harbour();
  expect((await colleague.send(path)).status).toBe(404);
  const [found] = await owner.share<Listed[]>(note, "GET", "mi");
  expect(found).toMatchObject({ principal: member, name: "Mia", detail: "mia@example.com" });
  expect(
    await owner.share<Added>(note, "POST", { principal: member, role: "viewer" }),
  ).toMatchObject({ share: { name: "Mia", role: "viewer" }, url: null });
  expect((await colleague.open("/")).text).toContain(path);
  expect((await colleague.post(path, { body: "Mine" })).status).toBe(403);
  // Someone who may only look sees who has access, and changes nothing.
  const seen = await colleague.share<Sharing>(note, "GET");
  expect(seen).toMatchObject({ roles: [], shares: [{ role: "owner" }, { role: "viewer" }] });
  expect(await colleague.share(note, "GET", "olive")).toEqual([]);
  for (const role of ["editor", "owner"])
    expect(await colleague.share(note, "POST", { principal: member, role })).toMatchObject({
      error: { code: "forbidden" },
    });

  await owner.share(note, "POST", { principal: member, role: "editor" });
  expect((await colleague.post(path, { body: "Ours" })).status).toBe(303);
  await owner.share(note, "DELETE", { principal: member });
  expect((await colleague.send(path)).status).toBe(404);
});

test("an editor cannot make owners, or touch one, and an item always has an owner", async () => {
  const { owner, colleague, note, member, store } = await harbour();
  await owner.share(note, "POST", { principal: member, role: "editor" });
  const [first] = store.shares(note);
  const olive = first?.principal;
  const refused = [
    [colleague, "POST", { principal: member, role: "owner" }, "invalid"],
    [colleague, "POST", { principal: olive, role: "viewer" }, "forbidden"],
    [colleague, "DELETE", { principal: olive }, "forbidden"],
    [owner, "DELETE", { principal: olive }, "conflict"],
    [owner, "POST", { principal: olive, role: "editor" }, "conflict"],
    [owner, "POST", { principal: member, role: "boss" }, "invalid"],
    [owner, "POST", { role: "viewer" }, "invalid"],
  ] as const;
  for (const [who, method, body, code] of refused)
    expect(await who.share(note, method, body), JSON.stringify(body)).toMatchObject({
      error: { code },
    });
  await owner.share(note, "POST", { principal: member, role: "owner" });
  await owner.share(note, "DELETE", { principal: olive });
  expect(store.shares(note)).toEqual([{ principal: member, role: "owner" }]);
});

test("somebody outside is invited by address, and lands on the note", async () => {
  const { world, visitor, owner, note, path } = await harbour();
  const invite = () =>
    owner.share<Added>(note, "POST", { email: "leo@client.example", role: "viewer" });
  const { share, url } = await invite();
  expect(share).toMatchObject({ kind: "invite", waiting: true, name: "leo@client.example" });
  const page = await new Browser(world).page(url ?? "");
  expect(page).toContain("Plan");
  const leo = new Browser(world);
  const accepted = await leo.post(url ?? "", { name: "Leo", password: "a long password" });
  expect(location(accepted)).toBe(ORIGIN + path);
  const guest = visitor(leo);
  expect(await guest.open(path)).toMatchObject({ url: ORIGIN + path, status: 200 });
  // He is in no organization, so he sees no colleagues and shares nothing on.
  expect((await guest.open("/")).text).not.toContain("New note");
  expect((await owner.share<Sharing>(note, "GET")).shares).toContainEqual(
    expect.objectContaining({ name: "Leo", waiting: false }),
  );
  // Shared with again, he needs no second link.
  expect((await invite()).url).toBeNull();
});

test("inviting the same address to the same note again gives a new link, not a second invitation", async () => {
  const { world, owner, note, id, store, wait } = await harbour();
  const invite = (to = note) =>
    owner.share<Added>(to, "POST", { email: "leo@client.example", role: "viewer" });
  const first = await invite();
  wait(15 * 24 * 60);
  // The library that signs people in has no clock of its own to move.
  vi.useFakeTimers({ toFake: ["Date"], now: world.ports.clock });
  onTestFinished(() => void vi.useRealTimers());
  await owner.open("/");
  const second = await invite();
  expect(second.share.principal).toBe(first.share.principal);
  expect(store.shares(note)).toHaveLength(2);
  expect((await new Browser(world).send(first.url ?? "")).status).toBe(404);
  expect((await new Browser(world).send(second.url ?? "")).status).toBe(200);
  // The link for another note goes on working beside it.
  const other = await invite(await owner.note(id, "Other"));
  expect(other.share.principal).not.toBe(first.share.principal);
  expect((await new Browser(world).send(second.url ?? "")).status).toBe(200);
});

test("nothing is shared across organizations, or where the admins do not allow it", async () => {
  const { world, olive, owner, note, id, wait, people } = await harbour();
  const other = await organization(olive, "Other");
  const stranger = await join(olive, other, { name: "Sam", email: "sam@example.com" });
  await stranger.page("/");
  const page = await olive.submit(`/organizations/${other}/groups`, "create", { name: "Team" });
  const group = /value="(grp_\w+)"/.exec(page)?.[1];
  for (const principal of [`organization:${other}`, `group:${group}`, "person:usr_x", "invite:x"])
    expect(await owner.share(note, "POST", { principal, role: "viewer" }), principal).toMatchObject(
      {
        error: { code: "forbidden" },
      },
    );
  expect(await owner.share(note, "POST", { principal: "anything", role: "viewer" })).toMatchObject({
    error: { code: "invalid" },
  });

  const visitorOf = (path: string) => owner.send(path);
  expect((await visitorOf(`/notes/${note}`)).status).toBe(200);
  await owner.share(note, "POST", { principal: "everyone", role: "viewer" });
  expect(await owner.share(note, "POST", { principal: "everyone", role: "editor" })).toMatchObject({
    error: { code: "invalid" },
  });
  const shares = (await owner.share<Sharing>(note, "GET")).shares;
  expect(await people.roleOf({ organization: id, shares }, null)).toBe("viewer");
  await olive.submit(`/organizations/${id}/settings`, "rules", {});
  wait(1);
  expect(await people.roleOf({ organization: id, shares }, null)).toBeNull();
  expect(await owner.share(note, "POST", { principal: "everyone", role: "viewer" })).toMatchObject({
    error: { code: "forbidden" },
  });
  expect(
    await owner.share(note, "POST", { email: "new@client.example", role: "viewer" }),
  ).toMatchObject({ error: { code: "forbidden", message: expect.stringContaining("Harbour") } });
  expect(world).toBeTruthy();
});

test("a page on another site cannot share anything", async () => {
  const { owner, note, member, store } = await harbour();
  const body = { principal: member, role: "viewer" };
  for (const headers of [
    { origin: "https://evil.example", "content-type": "application/json" },
    { origin: "null", "content-type": "application/json" },
    { origin: ORIGIN, "content-type": "text/plain" },
  ])
    expect(await owner.share(note, "POST", body, headers)).toMatchObject({
      error: { code: "forbidden" },
    });
  expect(store.shares(note)).toHaveLength(1);
});

test("leaving the organization closes the notes within a minute, also when they work with an agent", async () => {
  const { olive, project, owner, colleague, note, path, id, mia, member, wait, connection } =
    await harbour();
  await owner.share(note, "POST", { principal: member, role: "editor" });
  expect((await colleague.send(path)).status).toBe(200);
  await olive.submit(`/organizations/${id}/people`, "remove", { person: await idOf(mia, project) });
  wait(1);
  expect((await colleague.send(path)).status).toBe(404);

  // Without a connection the last answer counts for a while.
  expect((await owner.send(path)).status).toBe(200);
  connection(false);
  wait(9);
  expect((await owner.send(path)).status).toBe(200);
  wait(2);
  expect((await owner.send(path)).status).toBe(502);
});

test("an agent signs in by itself, sees what its person sees there, and shares nothing", async () => {
  const { world, project, olive, notes, owner, note, id, mia, member } = await harbour();
  const fetchNotes = (input: string | URL | Request, init?: RequestInit) =>
    notes(new Request(input, init));
  const first = await fetchNotes(`${ORIGIN}/mcp`, { method: "POST", body: "{}" });
  expect(first.status).toBe(401);
  const document = /resource_metadata="([^"]+)"/.exec(first.headers.get("www-authenticate") ?? "");
  expect(await (await fetchNotes(document?.[1] ?? "")).json()).toEqual({
    resource: `${ORIGIN}/mcp`,
    authorization_servers: [world.config.appOrigin],
    scopes_supported: ["read", "write"],
    bearer_methods_supported: ["header"],
  });

  // Each address below it describes itself, for clients that insist on the one they were given.
  const below = await fetchNotes(`${ORIGIN}/mcp/plans`, { method: "POST", body: "{}" });
  const described = /resource_metadata="([^"]+)"/.exec(below.headers.get("www-authenticate") ?? "");
  expect(described?.[1]).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp/plans`);
  expect(await (await fetchNotes(described?.[1] ?? "")).json()).toMatchObject({
    resource: `${ORIGIN}/mcp/plans`,
  });

  const connect = async (token: string) => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: fetchNotes,
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return async (name: string, args: Record<string, string> = {}) => {
      const { content } = await client.callTool({ name, arguments: args });
      return (content as { text: string }[])[0]?.text ?? "";
    };
  };
  await owner.share(note, "POST", { principal: member, role: "viewer" });
  const { access_token: token } = await connectAgent(mia, project, id, ["read"]);
  const call = await connect(token);
  expect(JSON.parse(await call("list_notes"))).toEqual([{ id: note, title: "Plan" }]);
  expect(await call("create_note", { title: "Mine", body: "" })).toContain("may not write");
  const mine = (await connectAgent(mia, project, "", ["read"])).access_token;
  expect(await (await connect(mine))("list_notes")).toBe("[]");

  await olive.submit(`/organizations/${id}/people`, "remove", { person: await idOf(mia, project) });
  await expect(call("list_notes")).rejects.toThrow();
  const refused = await fetchNotes(`${ORIGIN}/mcp`, {
    ...{ method: "POST", body: "{}", headers: { authorization: `Bearer ${token}` } },
  });
  expect(refused.headers.get("www-authenticate")).toContain('error="invalid_token"');
});

test("the MCP client signs in by itself at an address below the registered one", async () => {
  const { world, notes, id, mia } = await harbour();
  const address = new URL(`${ORIGIN}/mcp/plans`);
  const network = (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname, search } = new URL(request.url);
    return origin === ORIGIN ? notes(request) : world.fetch(pathname + search, request);
  };
  let sentTo: URL | null = null;
  const kept: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier: string } = {
    verifier: "",
  };
  const transport = () =>
    new StreamableHTTPClientTransport(address, {
      fetch: network,
      authProvider: {
        redirectUrl: AGENT_CALLBACK,
        clientMetadata: { client_name: "Claude", redirect_uris: [AGENT_CALLBACK] },
        clientInformation: () => kept.client,
        saveClientInformation: (client) => {
          kept.client = client;
        },
        tokens: () => kept.tokens,
        saveTokens: (tokens) => {
          kept.tokens = tokens;
        },
        redirectToAuthorization: (url) => {
          sentTo = url;
        },
        saveCodeVerifier: (verifier) => {
          kept.verifier = verifier;
        },
        codeVerifier: () => kept.verifier,
      },
    });
  const refused = transport();
  await expect(new Client({ name: "test", version: "1" }).connect(refused)).rejects.toThrow();
  const asked = sentTo as URL | null;
  expect(asked?.searchParams.get("resource")).toBe(address.href);

  const consent = await mia.page(location(await mia.send(`${asked?.pathname}${asked?.search}`)));
  const request = /name="request" value="([^"]+)"/.exec(consent)?.[1]?.replaceAll("&amp;", "&");
  const answer = await mia.post("/oauth2/consent", {
    ...{ request: request ?? "", organization: id, answer: "allow" },
    scope: ["read", "offline_access"],
  });
  await refused.finishAuth(new URL(location(answer)).searchParams);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport());
  const { tools } = await client.listTools();
  expect(tools.map(({ name }) => name)).toContain("list_notes");
});

test("work is paid by the organization of the note", async () => {
  const { olive, owner, path, id } = await harbour({ credits: true });
  const tidy = () => owner.post(`${path}/tidy`, { body: "a   b" });
  expect((await tidy()).status).toBe(402);
  await olive.submit("/server/organizations", "credits", {
    ...{ organization: id, credits: "1", note: "Gift", reference: "gift" },
  });
  expect((await tidy()).status).toBe(303);
  expect(await owner.send(path).then((page) => page.text())).toContain("a b");
  expect(await olive.page(`/organizations/${id}/usage`)).toContain("Tidied Plan");
  expect((await tidy()).status).toBe(303);
  expect((await tidy()).status).toBe(402);
});

test("an invited colleague can accept as somebody new", async () => {
  const { world, olive, id, visitor } = await harbour();
  const page = await olive.submit(`/organizations/${id}/people`, "invite", {
    email: "new@example.com",
  });
  const link = /<pre>([^<]+)</.exec(page)?.[1] ?? "";
  const fresh = visitor(await acceptAsNew(world, link, "New"));
  expect((await fresh.open("/")).text).toContain("New note");
});
