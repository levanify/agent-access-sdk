/**
 * Signing in, the OpenID Connect provider for projects, and the OAuth 2.1 server for agents. Both
 * servers answer at the same addresses; a client's id says which one it belongs to.
 */

import { AccessError } from "@agent-access/client";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { first, sql } from "../db/sql.ts";
import { allow } from "../directory/connections.ts";
import { accept, hasOpenInvitation, invitationOf } from "../directory/invitations.ts";
import { organizationsOf } from "../directory/organizations.ts";
import {
  checkPassword,
  createWithPassword,
  expiredRows,
  GUESSES,
  hasOperator,
  isStillPassword,
  operatorId,
  personByEmail,
  personById,
  personOfLink,
  readEmail,
  readName,
  signInLinkFor,
  tooMany,
  useSignInLink,
} from "../directory/people.ts";
import { productChoices } from "../directory/products.ts";
import { projectOf, projects } from "../directory/projects.ts";
import { chosenProducts, clientLabel, isProjectId, projectAt } from "../directory/rules.ts";
import type { Account } from "../directory/types.ts";
import { hashToken, sameText } from "../ids.ts";
import { mailSignInLink } from "../mail.ts";
import type { Context } from "../ports.ts";
import { ask } from "../promises.ts";
import { readRegistration } from "./clients.ts";
import {
  consentPage,
  forgotPage,
  invitationPage,
  linkPage,
  messagePage,
  signInPage,
} from "./pages.tsx";
import { readForm, readText, redirect, returnUrl } from "./request.ts";
import { AGENT_SCOPES, agentServer, authSecret, projectServer, providerServer } from "./server.ts";

const METHODS = ["GET", "POST"] as const;
type Handler = (request: Request, url: URL) => Promise<Response>;
export interface Route {
  GET?: Handler;
  POST?: Handler;
  /** For programs. Answers errors as JSON, and pages elsewhere may call it. */
  program?: true;
}

/** Only on routes that ignore cookies, so any origin may ask. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

const NOT_CONFIRMED =
  "Your sign-in did not confirm that the email address is yours. If it is a company account, ask its administrator to send the email_verified claim (for Entra ID: xms_edov).";
const ERRORS: Record<string, string> = {
  invalid_client:
    "This server does not know that app. Remove the connection in the app and add it again.",
  invalid_redirect:
    "The app asked to be answered at an address it did not register, so we stopped.",
  access_denied: "Sign-in was cancelled.",
  email_not_verified: NOT_CONFIRMED,
  // The same, when the address has an account already.
  account_not_linked: NOT_CONFIRMED,
  domain_not_allowed: "Addresses like yours cannot sign in here.",
  not_invited:
    "You need an invitation to sign in here. If you have one, check that it is for this address.",
};
const EXPIRED = "This page has expired";
const AGAIN = "Go back to the app and connect again.";

export interface Auth {
  /** Null when the address is not one of these. */
  handle(request: Request): Promise<Response | null>;
  /** By path. `*` stands for a token. */
  routes: Readonly<Record<string, Route>>;
  currentPerson(request: Request): Promise<Account | null>;
}

export function createAuth(ctx: Context): Auth {
  const { ports, config } = ctx;
  const { appOrigin, providers } = config;
  /** People choose a password only where nobody else can say who they are. */
  const passwords = providers.length === 0;
  const secret = () => authSecret(config);

  /**
   * Started on first use. Only a finished one is shared: on Workers a request cannot wait for work
   * that another request began, so requests that arrive before that each start their own.
   */
  const lazy = <S extends { $context: Promise<unknown> }>(start: (secret: string) => S) => {
    let ready: S | undefined;
    return async (): Promise<S> => {
      if (ready) return ready;
      const server = start(await secret());
      await server.$context;
      ready = server;
      return server;
    };
  };
  const mayJoin = (email: string) => ask(ctx, hasOpenInvitation(email));
  const agents = lazy((key) => agentServer(ctx, key, mayJoin));
  const people = lazy((key) => projectServer(ctx, key));
  const outside = lazy((key) => providerServer(ctx, key, mayJoin));

  /** Tidying is optional: if it fails, the next sign-in or token does it. */
  const tidy = () =>
    ports.defer(
      ask(ctx, expiredRows())
        .then((rows) => ports.db.batch(rows))
        .catch(() => {}),
    );

  async function currentPerson(request: Request): Promise<Account | null> {
    if (!request.headers.has("cookie")) return null;
    const found = await (await agents()).api.getSession({ headers: request.headers });
    return found && ask(ctx, personById(found.user.id));
  }

  async function startSession(request: Request, userId: string, returnTo: string | null) {
    const { headers } = await (await agents()).api.startSession({
      body: { userId },
      headers: request.headers,
      returnHeaders: true,
    });
    tidy();
    return redirect(returnUrl(returnTo, appOrigin), headers);
  }

  const buttons = (returnTo: string) =>
    providers.map(({ id, label }) => ({
      label,
      href: `/signin/with/${id}?return=${encodeURIComponent(returnTo)}`,
    }));
  const pathOf = (returnTo: string | null) =>
    returnUrl(returnTo, appOrigin).slice(appOrigin.length);

  const showSignIn = async (
    returnTo: string | null,
    problem?: { text: string; status: number },
  ) => {
    const path = pathOf(returnTo);
    return signInPage({
      returnTo: path,
      firstUse: !(await ask(ctx, hasOperator())),
      providers: buttons(path),
      open: config.signUp === "anyone",
      canMail: Boolean(ports.mail),
      leadsTo: projectBehind(path),
      problem,
    });
  };
  /** Only says where a form on our own page may lead. Whether the address is right is checked later. */
  const projectBehind = (path: string): URL | null => {
    const { pathname, searchParams } = new URL(path, appOrigin);
    const to = searchParams.get("redirect_uri") ?? "";
    return pathname === "/oauth2/authorize" && URL.canParse(to) ? new URL(to) : null;
  };
  const askToSignIn = (url: URL) =>
    redirect(`${appOrigin}/signin?return=${encodeURIComponent(url.pathname + url.search)}`);

  /**
   * Counted before looking at what was sent, so that many guesses at once do not slip through. The
   * limit for an address is high: whoever reaches it from many networks keeps its owner out too.
   */
  const guessing = async (request: Request, email?: string) =>
    (await ask(ctx, tooMany("sign-in", request, GUESSES))) ||
    (email !== undefined &&
      (await ask(ctx, tooMany("sign-in-to", await hashToken(email), { each: 1000, minutes: 60 }))));
  const wait = { text: "Too many tries. Wait 15 minutes, then try again.", status: 429 };

  const signIn: Handler = async (request) => {
    const form = await readForm(request, appOrigin);
    const returnTo = form.get("return");
    const email = (form.get("email") ?? "").trim().toLowerCase();
    if (form.get("with") === "owner-key") {
      if (await guessing(request)) return showSignIn(returnTo, wait);
      if (!(await sameText(form.get("key") ?? "", config.ownerKey)))
        return showSignIn(returnTo, { text: "That is not the owner key.", status: 403 });
      return startSession(
        request,
        await ask(ctx, operatorId({ name: form.get("name") ?? "", email })),
        returnTo,
      );
    }
    if (!passwords) return showSignIn(returnTo);
    if (await guessing(request, email)) return showSignIn(returnTo, wait);
    const found = await ask(ctx, checkPassword(email, form.get("password") ?? ""));
    if (found) {
      const response = await startSession(request, found.id, returnTo);
      // Somebody who took the account back meanwhile has ended only the sessions there were.
      if (await ask(ctx, isStillPassword(found))) return response;
    }
    return showSignIn(returnTo, { text: "That address and password do not match.", status: 403 });
  };

  const askForLink: Handler = async (request) => {
    const form = await readForm(request, appOrigin);
    let email: string;
    try {
      email = await ask(ctx, readEmail(form.get("email") ?? ""));
    } catch (error) {
      return forgotPage({ text: (error as AccessError).message, status: 400 });
    }
    if (await ask(ctx, tooMany("forgot", request, { each: 10, minutes: 60 })))
      return forgotPage({ text: "Too many tries. Wait an hour, then try again.", status: 429 });
    // After the answer, which is the same either way: neither it nor its delay says who has an account.
    ports.defer(
      (async () => {
        if (await ask(ctx, tooMany("forgot-of", await hashToken(email), { each: 5, minutes: 60 })))
          return;
        const token = await ask(ctx, signInLinkFor(email));
        if (token) await ask(ctx, mailSignInLink(email, `${appOrigin}/signin/link/${token}`));
      })(),
    );
    return messagePage(
      200,
      "Look at your email",
      "If there is an account with that address, a link to choose a new password is on its way. It works for an hour.",
    );
  };

  const signInOutside = (id: string): Handler => {
    return async (_, url) => {
      const { headers, response } = await (await outside()).api.signInSocial({
        body: { provider: id, callbackURL: returnUrl(url.searchParams.get("return"), appOrigin) },
        returnHeaders: true,
      });
      if (!response.url) throw new AccessError("upstream", "The sign-in provider did not answer.");
      return redirect(response.url, headers);
    };
  };
  const comeBack: Handler = async (request, url) =>
    (await outside()).handler(
      new Request(`${appOrigin}${url.pathname}${url.search}`, { headers: request.headers }),
    );

  const lastPart = (url: URL) => url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  const deadLink = () =>
    messagePage(
      404,
      "This link no longer works",
      "Links work once, for a limited time. Ask the person who sent it for a new one.",
    );

  const showLink: Handler = async (_, url) => {
    const person = passwords ? await ask(ctx, personOfLink(lastPart(url))) : null;
    return person ? linkPage({ email: person.email }) : deadLink();
  };
  const answerLink: Handler = async (request, url) => {
    const form = await readForm(request, appOrigin);
    const person = passwords ? await ask(ctx, personOfLink(lastPart(url))) : null;
    if (!person) return deadLink();
    try {
      const id = await ask(ctx, useSignInLink(lastPart(url), form.get("password") ?? ""));
      return id ? startSession(request, id, null) : deadLink();
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return linkPage({ email: person.email, problem: error.message });
    }
  };

  /** Whoever holds an invitation can make an account for its address, unless it has one. */
  const mayCreate = async (invitation: { email: string; byOperator: boolean }) => {
    if (!passwords) return false;
    const existing = await ask(ctx, personByEmail(invitation.email));
    return !existing || (invitation.byOperator && !existing.confirmed);
  };
  const showInvitation = async (request: Request, url: URL, problem?: string) => {
    const invitation = await ask(ctx, invitationOf(lastPart(url)));
    if (!invitation) return deadLink();
    return invitationPage({
      invitation,
      person: await currentPerson(request),
      providers: buttons(url.pathname),
      create: await mayCreate(invitation),
      signIn: `/signin?return=${encodeURIComponent(url.pathname)}`,
      problem,
    });
  };
  const answerInvitation: Handler = async (request, url) => {
    const form = await readForm(request, appOrigin);
    const token = lastPart(url);
    const invitation = await ask(ctx, invitationOf(token));
    if (!invitation) return deadLink();
    const after = invitation.returnTo || `${appOrigin}/`;
    try {
      const person = await currentPerson(request);
      if (person) {
        await ask(ctx, accept(person, token));
        return redirect(after);
      }
      if (!(await mayCreate(invitation))) return askToSignIn(url);
      const id = await ask(
        ctx,
        createWithPassword(
          {
            email: invitation.email,
            name: await ask(ctx, readName(form.get("name") ?? "", "yourself")),
          },
          form.get("password") ?? "",
          invitation.byOperator,
        ),
      );
      const created = await ask(ctx, personById(id));
      if (!created) return deadLink();
      await ask(ctx, accept(created, token));
      const response = await startSession(request, id, null);
      response.headers.set("Location", after);
      return response;
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return showInvitation(request, url, error.message);
    }
  };

  const signOut: Handler = async (request) => {
    await readForm(request, appOrigin);
    const { headers } = await (await agents()).api.signOut({
      headers: request.headers,
      returnHeaders: true,
    });
    return redirect(`${appOrigin}/signin`, headers);
  };

  const authorize: Handler = async (request, url) => {
    const query = new URLSearchParams(url.search);
    const signedIn = await currentPerson(request);
    const forProject = isProjectId(query.get("client_id") ?? "");
    if (!signedIn && !(forProject && query.get("prompt") === "none")) return askToSignIn(url);
    if (forProject) {
      // Whoever asks to sign in again would come back here signed in, and be asked again.
      if (query.get("prompt") !== "none") query.delete("prompt");
      query.delete("max_age");
    } else {
      const all = (await ask(ctx, projects())).filter((project) => project.resource);
      const wanted = query.get("resource") ?? (all.length === 1 ? all[0]?.resource : null);
      const project = projectAt(all, wanted ?? "");
      if (!project?.resource)
        return messagePage(
          400,
          "That did not work",
          "The app did not say what it wants to use, or this server does not know it.",
        );
      const client = query.get("client_id") ?? "";
      // Its address is a document that better-auth asks us to fetch.
      if (
        client.startsWith("https://") &&
        !(await first(
          ports.db,
          sql`SELECT 1 AS found FROM auth_oauth_client WHERE client_id = ${client}`,
        )) &&
        (await ask(ctx, tooMany("client", signedIn?.id ?? "", { each: 30, minutes: 60 })))
      )
        return messagePage(
          429,
          "Too many new apps",
          "You connected many apps in a short time. Wait an hour, then try again.",
        );
      query.set("resource", project.resource);
      // Without `offline_access` a client that forgot to ask would be cut off after an hour. The
      // person can still say no: it is one of the checkboxes.
      const asked = query.get("scope")?.split(" ").filter(Boolean) ?? project.scopes;
      const offered = AGENT_SCOPES.filter(
        (scope) =>
          scope === "offline_access" || (project.scopes.includes(scope) && asked.includes(scope)),
      );
      query.set("scope", offered.join(" "));
      // Always ask, even a client allowed before: any program can use the public id of another one
      // that is answered on this computer. These are not the client's to choose, then.
      query.set("prompt", "consent");
      query.delete("max_age");
    }
    const headers = new Headers(request.headers);
    headers.set("accept", "text/html");
    return (await (forProject ? people() : agents())).handler(
      new Request(`${appOrigin}/oauth2/authorize?${query}`, { headers }),
    );
  };

  /** What better-auth checked and signed before it sent the person to the consent page. */
  const readConsent = async (signed: string) => {
    if (!(await verifyOAuthQueryParams(signed, await secret()))) return null;
    const query = new URLSearchParams(signed);
    const project = await ask(ctx, projectOf(query.get("resource") ?? ""));
    const client = await first<{ id: string; name: string | null; discovery: string | null }>(
      ports.db,
      sql`SELECT client_id AS id, name, client_discovery_id AS discovery FROM auth_oauth_client
          WHERE client_id = ${query.get("client_id")}`,
    );
    const asked = query.get("scope")?.split(" ") ?? [];
    return (
      project &&
      client && { query, project, client, scopes: AGENT_SCOPES.filter((s) => asked.includes(s)) }
    );
  };

  const showConsent: Handler = async (request, url) => {
    const person = await currentPerson(request);
    if (!person) return askToSignIn(url);
    const signed = url.search.slice(1);
    const asked = await readConsent(signed);
    if (!asked) return messagePage(400, EXPIRED, AGAIN);
    const { client, project, query, scopes } = asked;
    const organizations = await ask(ctx, organizationsOf(person.id));
    const products =
      project.kind === "gateway"
        ? await ask(ctx, productChoices(person.id, organizations))
        : undefined;
    if (products && !products.length)
      return messagePage(
        403,
        "No products available",
        "Ask your organization to give you access to a product before connecting.",
      );
    return consentPage({
      products,
      person,
      organizations,
      project,
      clientName: clientLabel(client.name),
      verifiedHost: client.discovery ? new URL(client.id).host : null,
      redirectUri: new URL(query.get("redirect_uri") as string),
      scopes,
      request: signed,
    });
  };

  const answerConsent: Handler = async (request) => {
    const form = await readForm(request, appOrigin);
    const person = await currentPerson(request);
    const signed = form.get("request") ?? "";
    const asked = person && (await readConsent(signed));
    if (!asked) return messagePage(400, EXPIRED, AGAIN);
    const accepted = form.get("answer") === "allow";
    let scope: string | undefined;
    if (accepted) {
      const chosen = asked.scopes.filter((s) => form.getAll("scope").includes(s));
      const allowed = await ask(
        ctx,
        allow(person, asked.client, {
          ...(asked.project.kind === "gateway" && {
            targets: chosenProducts(form),
          }),
          project: asked.project,
          organization: form.get("organization") || null,
          scopes: chosen,
          stays: chosen.includes("offline_access"),
        }),
      );
      scope = [...allowed, ...chosen.filter((s) => s === "offline_access")].join(" ");
    }
    const { url } = await (await agents()).api.oauth2Consent({
      body: { accept: accepted, scope, oauth_query: signed },
      headers: request.headers,
    });
    return redirect(url);
  };

  /** Tokens are kept for the address a project registered, and a client may name one below it. */
  const withRegisteredAddress = async (body: string) => {
    const form = new URLSearchParams(body);
    const asked = form.getAll("resource");
    if (!asked.length) return body;
    const all = await ask(ctx, projects());
    form.delete("resource");
    for (const address of asked)
      form.append("resource", projectAt(all, address)?.resource ?? address);
    return form.toString();
  };

  /** For programs, which bring no cookie. */
  const forward: Handler = async (request, url) => {
    const registering = url.pathname === "/oauth2/register";
    if (registering && (await ask(ctx, tooMany("register", request, { each: 100, minutes: 60 }))))
      return Response.json(
        {
          error: "temporarily_unavailable",
          error_description: "Too many registrations. Try later.",
        },
        { status: 429, headers: { "Retry-After": "3600" } },
      );
    const headers = new Headers(request.headers);
    headers.delete("cookie");
    let body = registering ? await readRegistration(request) : await readText(request);
    const forProject = isProjectId(clientOf(headers, body));
    if (forProject) body = secretAsHeader(headers, body);
    else if (!registering) body = await withRegisteredAddress(body);
    const server = forProject ? await people() : await agents();
    const response = await server.handler(
      new Request(`${appOrigin}${url.pathname}`, { method: "POST", headers, body }),
    );
    if (response.ok) tidy();
    return response;
  };
  /** Name and address of whoever just signed in to a project, and the keys that identity tokens are signed with. */
  const askPeople: Handler = async (request, url) => {
    const headers = new Headers(request.headers);
    headers.delete("cookie");
    return (await people()).handler(new Request(`${appOrigin}${url.pathname}`, { headers }));
  };

  const cached = { headers: { "Cache-Control": "public, max-age=3600" } };
  /** Leaves out what better-auth could do but we do not serve. */
  const served = (all: object) =>
    Object.fromEntries(
      Object.entries(all).filter(
        ([name, value]) =>
          value !== undefined && !/^(introspection|backchannel|dpop|end_session)_/.test(name),
      ),
    );
  const agentMetadata = async () => served(await (await agents()).api.getOAuthServerConfig());
  const oauthMetadata: Handler = async () => Response.json(await agentMetadata(), cached);
  /** Agents may look here too, so it says what both kinds of client need. */
  const openIdMetadata: Handler = async () => {
    const forAgents = await agentMetadata();
    const forProjects = served(await (await people()).api.getOpenIdConfig());
    const both = (name: string) => [
      ...new Set([forProjects, forAgents].flatMap((m) => (m[name] as string[] | undefined) ?? [])),
    ];
    return Response.json(
      {
        ...forAgents,
        ...forProjects,
        scopes_supported: both("scopes_supported"),
        grant_types_supported: both("grant_types_supported"),
        token_endpoint_auth_methods_supported: both("token_endpoint_auth_methods_supported"),
      },
      cached,
    );
  };

  const showError: Handler = async (_, url) => {
    const error = url.searchParams.get("error") ?? "";
    // Only our own words: the address could have been written by anyone.
    const why = Object.hasOwn(ERRORS, error) && ERRORS[error];
    const next = why || "Go back to where you started and try again.";
    return messagePage(400, "That did not work", next);
  };

  const routes: Record<string, Route> = {
    "/signin": {
      GET: async (request, url) => {
        const returnTo = url.searchParams.get("return");
        return (await currentPerson(request))
          ? redirect(returnUrl(returnTo, appOrigin))
          : showSignIn(returnTo);
      },
      POST: signIn,
    },
    "/signin/error": { GET: showError },
    "/signin/link/*": { GET: showLink, POST: answerLink },
    "/invitations/*": { GET: showInvitation, POST: answerInvitation },
    "/signout": { POST: signOut },
    "/oauth2/authorize": { GET: authorize },
    "/oauth2/consent": { GET: showConsent, POST: answerConsent },
    "/oauth2/token": { POST: forward, program: true },
    "/oauth2/register": { POST: forward, program: true },
    "/oauth2/revoke": { POST: forward, program: true },
    "/oauth2/userinfo": { GET: askPeople, program: true },
    "/jwks": { GET: askPeople, program: true },
    "/.well-known/oauth-authorization-server": { GET: oauthMetadata, program: true },
    "/.well-known/openid-configuration": { GET: openIdMetadata, program: true },
  };
  for (const { id } of providers) {
    routes[`/signin/with/${id}`] = { GET: signInOutside(id) };
    routes[`/callback/${id}`] = { GET: comeBack };
  }
  if (passwords && ports.mail)
    routes["/signin/forgot"] = { GET: async () => forgotPage(), POST: askForLink };
  const routeOf = (path: string) => (Object.hasOwn(routes, path) ? routes[path] : undefined);

  async function answer(route: Route, request: Request, url: URL) {
    if (route.program && request.method === "OPTIONS") return new Response(null, { status: 204 });
    const handler = METHODS.includes(request.method as "GET") && route[request.method as "GET"];
    if (!handler)
      return new Response(null, {
        status: 405,
        headers: { Allow: METHODS.filter((method) => route[method]).join(", ") },
      });
    try {
      return await handler(request, url);
    } catch (error) {
      const { status, message } = expected(error);
      if (!route.program) return messagePage(status, "That did not work", message);
      const refused =
        url.pathname === "/oauth2/register" ? "invalid_client_metadata" : "invalid_request";
      return Response.json(
        { error: status < 500 ? refused : "server_error", error_description: message },
        { status },
      );
    }
  }

  return {
    async handle(request) {
      const url = new URL(request.url);
      const route = routeOf(url.pathname) ?? routeOf(url.pathname.replace(/[^/]+$/, "*"));
      if (!route) return null;
      const response = await answer(route, request, url);
      if (route.program)
        for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
      return response;
    },
    routes,
    currentPerson,
  };
}

/**
 * Libraries send a project's secret in the header or in the form, and better-auth accepts only the
 * one that a client was registered with. Changes `headers` and returns the form without it.
 */
function secretAsHeader(headers: Headers, body: string): string {
  const form = new URLSearchParams(body);
  const [id, secret] = [form.get("client_id"), form.get("client_secret")];
  // Ours are made of plain letters, and `btoa` fails on anything else.
  if (!id || !/^\w+$/.test(`${id}${secret ?? ""}`) || headers.has("authorization")) return body;
  headers.set("authorization", `Basic ${btoa(`${id}:${secret}`)}`);
  form.delete("client_id");
  form.delete("client_secret");
  return form.toString();
}

/** The client that sent a request to the token endpoint: from Basic auth, or from the form. */
function clientOf(headers: Headers, body: string): string {
  const basic = /^Basic +(.+)$/i.exec(headers.get("authorization") ?? "")?.[1];
  if (!basic) return new URLSearchParams(body).get("client_id") ?? "";
  try {
    return decodeURIComponent(atob(basic).split(":")[0] ?? "");
  } catch {
    return "";
  }
}

/** Turns an error into something to show, or throws it on if it is a bug. */
function expected(error: unknown): { status: number; message: string } {
  if (error instanceof AccessError) return error;
  // better-auth's own, for example when the consent page was open too long.
  const status = (error as { statusCode?: unknown })?.statusCode;
  if (typeof status === "number" && status < 500)
    return { status, message: "Go back to where you started and try again." };
  throw error;
}
