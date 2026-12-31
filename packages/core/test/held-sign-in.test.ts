/** What people, agents and projects see while they sign in. See `held.test.ts`. */
import { describe, test, vi } from "vitest";
import { cast } from "./cast.ts";
import { pretendProvider } from "./provider.ts";
import {
  AGENT_CALLBACK,
  askConsent,
  Browser,
  challengeFor,
  idOf,
  join,
  location,
  OWNER_KEY,
  organization,
  registerAgent,
  shown,
  VERIFIER,
  World,
} from "./support.ts";
import { basic, EVIL, HOSTILE, held, same, ticking, transcript } from "./transcript.ts";

const holdLog = held("log-sign-in");

describe("signing in", () => {
  test("where people have passwords", async () => {
    const pages = transcript();
    const world = await World.start({ mail: true });
    ticking(world);
    const visit = async (name: string, answer: Promise<Response>) =>
      pages.answer(pages.plain(name), await answer);
    const nobody = new Browser(world);
    await visit("first use", nobody.send("/signin"));
    await visit("not signed in", nobody.send("/agents?x=1"));
    const enter = { with: "owner-key", key: OWNER_KEY, name: "Olive", email: "olive@example.com" };
    await visit("wrong key", nobody.post("/signin", { ...enter, key: "no" }));
    await visit("no name", nobody.post("/signin", { ...enter, name: "" }));
    await visit("no address", nobody.post("/signin", { ...enter, email: "olive" }));
    const olive = new Browser(world);
    await visit("owner key", olive.post("/signin", { ...enter, return: "/agents" }));
    await visit("signed in already", olive.send("/signin?return=/account"));
    await visit("sign in", nobody.send("/signin?return=/agents%3Fx=%3Cb%3E"));
    for (const to of [EVIL, "//evil.example", "/\\evil.example", "/.//evil.example", "x"])
      await visit(`return ${to}`, nobody.send(`/signin?return=${encodeURIComponent(to)}`));
    await visit("wrong password", nobody.post("/signin", { email: "a@b.example", password: "x" }));
    await visit("from elsewhere", nobody.post("/signin", enter, EVIL));
    const acme = await organization(olive);
    const people = `/organizations/${acme}/people`;
    const invite = async (form: Record<string, string>) =>
      shown(await olive.submit(people, "invite", form));
    const link = new URL(await invite({ email: "mia@example.com" })).pathname;
    await visit("invitation", nobody.send(link));
    await visit("invitation, signed in as another", olive.send(link));
    await visit("invitation for another", olive.post(link));
    await visit("short password", nobody.post(link, { name: "Mia", password: "short" }));
    await visit("no name", nobody.post(link, { name: "", password: "a long password" }));
    const mia = new Browser(world);
    await visit("accept", mia.post(link, { name: "Mia", password: "a long password" }));
    await visit("used", mia.send(link));
    await visit("used, sent", mia.post(link));
    const again = await invite({ email: "noa@example.com", role: "admin" });
    const noa = new URL(again).pathname;
    await join(olive, await organization(olive, "Other"), {
      name: "Noa",
      email: "noa@example.com",
    });
    await visit("invitation with an account", nobody.send(noa));
    await visit("invitation with an account, sent", nobody.post(noa, { name: "N", password: "x" }));
    const project = await world.project();
    const asked = {
      ...{ person: await idOf(mia, project), organization: acme, email: "guest@example.com" },
      ...{ about: HOSTILE, returnTo: `${project.origin}/b/1` },
    };
    const { url } = await world.call(project, "invite", asked);
    const guest = new URL(url ?? "").pathname;
    await visit("item", nobody.send(guest));
    await visit(
      "item accepted",
      nobody.post(guest, { name: "Guest", password: "a long password" }),
    );
    const outside = new Browser(world);
    await visit("forgot", outside.send("/signin/forgot"));
    await visit("forgot, no address", outside.post("/signin/forgot", { email: "x" }));
    await visit("forgot, sent", outside.post("/signin/forgot", { email: "mia@example.com" }));
    await visit("forgot, nobody", outside.post("/signin/forgot", { email: "no@example.com" }));
    await Promise.all(world.deferred.splice(0));
    const mail = world.mails.at(-1);
    const signin = /\/signin\/link\/\w+/.exec(mail?.text ?? "")?.[0] ?? "";
    await visit("link", outside.send(signin));
    await visit("link, short password", outside.post(signin, { password: "x" }));
    await visit("link, sent", outside.post(signin, { password: "another password" }));
    await visit("link, used", outside.send(signin));
    await visit("sign out", outside.post("/signout"));
    for (const error of ["access_denied", "email_not_verified", "constructor", ""])
      await visit(`error ${error}`, outside.send(`/signin/error?error=${error}`));
    const guess = { email: "mia@example.com", password: "a guess at it" };
    for (let at = 0; at < 20; at++) await outside.post("/signin", guess);
    await visit("too many guesses", outside.post("/signin", guess));
    await visit("too many keys", outside.post("/signin", { with: "owner-key", key: "x" }));
    pages.add(
      "\n### mails",
      ...world.mails.map((each) => pages.plain(JSON.stringify(each, null, 1))),
    );
    await same("sign-in", pages.text());
  });

  test("for agents and projects", async () => {
    const pages = transcript();
    const c = await cast(ticking);
    const { world, mia } = c;
    const { boards, kit } = c.projects;
    const visit = async (name: string, answer: Promise<Response>) =>
      pages.answer(pages.plain(name), await answer);
    const client = await registerAgent(world, { client_name: HOSTILE });
    const app = await registerAgent(world, { redirect_uris: ["com.example.app:/back"] });
    const query = async (more: Record<string, string> = {}) =>
      `/oauth2/authorize?${new URLSearchParams({
        ...{ client_id: client, redirect_uri: AGENT_CALLBACK, response_type: "code", state: "s" },
        ...{ code_challenge: await challengeFor(VERIFIER), code_challenge_method: "S256" },
        ...{ resource: boards.resource, ...more },
      })}`;
    await visit("not signed in", c.stranger.send(await query()));
    await visit("authorize", mia.send(await query()));
    await visit("authorize below", mia.send(await query({ resource: `${boards.resource}/team` })));
    await visit("nothing named", mia.send(await query({ resource: "https://no.example" })));
    await visit("unknown client", mia.send(await query({ client_id: "nobody" })));
    await visit("other callback", mia.send(await query({ redirect_uri: `${EVIL}/cb` })));
    await visit("no code_challenge", mia.send(await query({ code_challenge: "" })));
    const consent = async (id: string, more: Record<string, string>) =>
      location(await mia.send(await query({ client_id: id, ...more })));
    await visit("consent", mia.send(await consent(client, {})));
    await visit("consent for less", mia.send(await consent(client, { scope: "read" })));
    const back = { redirect_uri: "com.example.app:/back" };
    await visit("consent of an app", mia.send(await consent(app, back)));
    await visit("consent for Kit", mia.send(await consent(client, { resource: kit.resource })));
    await visit(
      "consent for Kit, two",
      c.olive.send(await consent(client, { resource: kit.resource })),
    );
    await visit("consent, stranger", c.stranger.send(await consent(client, {})));
    await visit("consent, changed", mia.send(`${await consent(client, {})}x`));
    const { request } = await askConsent(mia, client, { resource: boards.resource });
    const answer = { request, organization: c.acme, scope: ["read", "write", "offline_access"] };
    await visit("deny", mia.post("/oauth2/consent", { ...answer, answer: "deny" }));
    await visit("nothing chosen", mia.post("/oauth2/consent", { request, answer: "allow" }));
    await visit(
      "from elsewhere",
      mia.post("/oauth2/consent", { ...answer, answer: "allow" }, EVIL),
    );
    const allowed = await mia.post("/oauth2/consent", { ...answer, answer: "allow" });
    const code = new URL(location(allowed)).searchParams.get("code") ?? "";
    await visit("allow", Promise.resolve(allowed));
    const token = (form: Record<string, string>, authorization?: string) =>
      world.fetch("/oauth2/token", {
        ...{ method: "POST", body: new URLSearchParams(form) },
        ...(authorization && { headers: { authorization } }),
      });
    const exchange = {
      ...{ grant_type: "authorization_code", client_id: client, code, code_verifier: VERIFIER },
      ...{ redirect_uri: AGENT_CALLBACK, resource: `${boards.resource}/team` },
    };
    await visit("token, wrong verifier", token({ ...exchange, code_verifier: "w".repeat(64) }));
    await visit("token", token(exchange));
    await visit("token, used", token(exchange));
    await visit("token, no client", token({ grant_type: "refresh_token", refresh_token: "x" }));
    await visit("token, project", token({ grant_type: "authorization_code" }, basic(boards)));
    await visit("token, wrong secret", token(exchange, basic({ id: boards.id, secret: "no" })));
    const post = (path: string, body: string) => world.fetch(path, { method: "POST", body });
    await visit("revoke", post("/oauth2/revoke", `client_id=${client}&token=x`));
    for (const body of ["", "[]", "{}", '{"jwks_uri":"https://x.example"}', "x".repeat(6000)])
      await visit(`register ${body.slice(0, 40)}`, post("/oauth2/register", body));
    const uris = { client_name: "A", redirect_uris: [AGENT_CALLBACK], more: "x" };
    await visit("register", post("/oauth2/register", JSON.stringify(uris)));
    await visit("userinfo", world.fetch("/oauth2/userinfo"));
    await visit("agent metadata", world.fetch("/.well-known/oauth-authorization-server"));
    await visit("openid metadata", world.fetch("/.well-known/openid-configuration"));
    const paths = ["/signin", "/signout", "/oauth2/token", "/oauth2/authorize", "/oauth2/consent"];
    for (const path of [...paths, "/jwks", "/signin/link/x", "/invitations/x"])
      for (const method of ["OPTIONS", "PUT", "HEAD"])
        await visit(`${method} ${path}`, world.fetch(path, { method }));
    await same("oauth", pages.text());
  });

  test("with a provider", async () => {
    const pages = transcript();
    const google = await pretendProvider("https://accounts.google.com", "us");
    vi.stubGlobal("fetch", google.answer);
    const provider = {
      ...{ id: "google", label: "Google", issuer: "https://accounts.google.com" },
      ...{ clientId: "us", clientSecret: "s" },
    };
    const world = await World.start({
      ...{ appOrigin: "https://access.example.com", signUp: "anyone", providers: [provider] },
    });
    ticking(world);
    const mia = new Browser(world);
    const visit = async (name: string, answer: Promise<Response>) =>
      pages.answer(pages.plain(name), await answer);
    await visit("first use", mia.send("/signin"));
    await world.operator();
    await visit("sign in", mia.send("/signin"));
    await visit(
      "password is ignored",
      mia.post("/signin", { email: "a@b.example", password: "x" }),
    );
    await visit("forgot", mia.send("/signin/forgot"));
    await visit("link", mia.send("/signin/link/signin_x"));
    await visit("with Google", mia.send(`/signin/with/google?return=${EVIL}`));
    await visit("wrong state", mia.send("/callback/google?code=c&state=x"));
    const who = { sub: "g1", name: HOSTILE, email: "mia@example.com" };
    pages.add(await google.signIn(new Browser(world), "google", { ...who, email_verified: false }));
    pages.add(await google.signIn(mia, "google", { ...who, email_verified: true }, "/account"));
    for (const path of ["/", "/account", "/agents"]) await visit(`then ${path}`, mia.send(path));
    await same("provider", pages.text());
    vi.unstubAllGlobals();
  });
});

holdLog();
