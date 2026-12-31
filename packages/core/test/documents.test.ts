/** What strangers say about their apps: in a document on their own server, or when they register. */
import { beforeEach, describe, expect, test } from "vitest";
import {
  AGENT_CALLBACK,
  askConsent,
  Browser,
  location,
  type Project,
  registerAgent,
  World,
} from "./support.ts";

const APP = "https://app.example.com/client.json";
const good = {
  ...{ client_id: APP, client_name: "Planner", redirect_uris: [AGENT_CALLBACK] },
  token_endpoint_auth_method: "none",
};

let world: World;
let olive: Browser;
let boards: Project;
let fetched: string[];

beforeEach(async () => {
  world = await World.start();
  olive = await world.operator();
  boards = await world.project();
  fetched = [];
});

function serve(document: unknown, init?: ResponseInit) {
  world.ports.outbound = async (request) => {
    fetched.push(request.url);
    return new Response(typeof document === "string" ? document : JSON.stringify(document), init);
  };
}
const ask = async (client: string) =>
  (await askConsent(olive, client, { resource: boards.resource })).page;

describe("an app that describes itself in a document", () => {
  test("is shown by its name and by the server that vouches for it", async () => {
    serve(good);
    const page = await ask(APP);
    expect(page).toContain("Allow Planner to use Boards?");
    expect(page).toContain("app.example.com");
    expect(fetched).toEqual([APP]);
  });

  test("is looked up only for somebody who is signed in and about to allow it", async () => {
    serve(good);
    const stranger = new Browser(world);
    const query = new URLSearchParams({ client_id: APP, resource: boards.resource });
    expect(location(await stranger.send(`/oauth2/authorize?${query}`))).toContain("/signin");
    for (const form of [
      { grant_type: "authorization_code", code: "x", redirect_uri: AGENT_CALLBACK },
      { grant_type: "refresh_token", refresh_token: "x" },
    ])
      for (const path of ["/oauth2/token", "/oauth2/revoke"])
        await stranger.post(path, { ...form, client_id: APP, token: "x", code_verifier: "x" });
    expect(fetched).toEqual([]);
  });

  test.each([
    "https://localhost/client.json",
    "https://127.0.0.1/client.json",
    "https://[::1]/client.json",
    "https://kit.internal/client.json",
    "https://printer.local/client.json",
    "https://app.example.com:8443/client.json",
    "https://me:secret@app.example.com/client.json",
    "https://app.example.com/",
    "https://app.example.com/a/../client.json",
    "https://APP.example.com/client.json",
  ])("is not asked for at %s", async (client) => {
    serve({ ...good, client_id: client });
    expect(await ask(client)).not.toContain("Allow Planner");
    expect(fetched).toEqual([]);
  });

  test.each([
    ["speaks for another app", { ...good, client_id: "https://other.example.com/client.json" }],
    ["brings a secret", { ...good, client_secret: "s" }],
    ["says nowhere to go back to", { ...good, redirect_uris: undefined }],
    ["is too long", { ...good, client_name: "x".repeat(6_000) }],
    ["is no JSON", "<html>"],
  ])("is refused when the document %s", async (_, document) => {
    serve(document);
    expect(await ask(APP)).toContain("This server does not know that app");
    expect(fetched).toEqual([APP]);
  });

  test("is refused when its server sends us elsewhere", async () => {
    serve(good, { status: 302, headers: { location: "https://other.example.com/" } });
    expect(await ask(APP)).toContain("This server does not know that app");
  });
});

test("of a registration only what we use is kept", async () => {
  const id = await registerAgent(world, {
    ...{ skip_consent: true, enable_end_session: true, client_id: "mine", disabled: true },
    ...{ contacts: ["me@example.com"], tos_uri: "https://evil.example/", software_id: "planner-9" },
  });
  const [found] = await world.ports.db.batch([
    { sql: "SELECT * FROM auth_oauth_client WHERE client_id = ?", params: [id] },
  ]);
  const kept = JSON.stringify(found?.rows);
  expect(kept).toContain("Claude");
  for (const dropped of ["mine", "me@example.com", "evil.example", "planner-9"])
    expect(kept).not.toContain(dropped);
});

test("an app that is registered with somebody's cookie does not become theirs", async () => {
  const answer = await olive.send("/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...{ client_name: "Claude", redirect_uris: [AGENT_CALLBACK] },
      token_endpoint_auth_method: "none",
    }),
  });
  const { client_id: id } = (await answer.json()) as { client_id: string };
  expect(answer.ok).toBe(true);
  const [found] = await world.ports.db.batch([
    { sql: "SELECT user_id FROM auth_oauth_client WHERE client_id = ?", params: [id] },
  ]);
  expect(found?.rows).toEqual([{ user_id: null }]);
});

test("nobody can send more than we read", async () => {
  const body = JSON.stringify({ person: "x".repeat(70 * 1024) });
  const answer = await world.ask(boards, "identity", JSON.parse(body));
  expect(await answer.json()).toMatchObject({ error: { code: "limit" } });
  const form = await olive.post("/account", { do: "x", name: "x".repeat(70 * 1024) });
  expect(form.status).toBe(answer.status);
});
