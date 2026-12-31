/** What programs ask, which bring no cookie: tokens, registration, keys and what this server can do. */
import { Effect, Result } from "effect";
import { tooMany } from "../directory/people.ts";
import { projects } from "../directory/projects.ts";
import { isProjectId, projectAt } from "../directory/rules.ts";
import { Settings } from "../host.ts";
import { readSent } from "../http/body.ts";
import { readRegistration } from "./clients.ts";
import { asked, Servers } from "./servers.ts";
import { tidy } from "./sign-in.ts";

/** Tokens are kept for the address a project registered, and a client may name one below it. */
const withRegisteredAddress = Effect.fnUntraced(function* (body: string) {
  const form = new URLSearchParams(body);
  const wanted = form.getAll("resource");
  if (!wanted.length) return body;
  const all = yield* projects();
  form.delete("resource");
  for (const address of wanted)
    form.append("resource", projectAt(all, address)?.resource ?? address);
  return form.toString();
});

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
  const named = Result.try({
    try: () => decodeURIComponent(atob(basic).split(":")[0] ?? ""),
    catch: () => "",
  });
  return Result.merge(named);
}

export const forward = Effect.fn("auth.forward")(function* (request: Request, url: URL) {
  const { appOrigin } = yield* Settings;
  const registering = url.pathname === "/oauth2/register";
  if (registering && (yield* tooMany("register", request, { each: 100, minutes: 60 })))
    return Response.json(
      {
        error: "temporarily_unavailable",
        error_description: "Too many registrations. Try later.",
      },
      { status: 429, headers: { "Retry-After": "3600" } },
    );
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  const given = registering ? yield* readRegistration(request) : yield* readSent(request);
  const forProject = isProjectId(clientOf(headers, given));
  const body = forProject
    ? secretAsHeader(headers, given)
    : registering
      ? given
      : yield* withRegisteredAddress(given);
  const servers = yield* Servers;
  const { handler } = yield* forProject ? servers.people : servers.agents;
  const response = yield* asked(() =>
    handler(new Request(`${appOrigin}${url.pathname}`, { method: "POST", headers, body })),
  );
  if (response.ok) yield* tidy();
  return response;
});

/** Name and address of whoever just signed in to a project, and the keys that identity tokens are signed with. */
export const askPeople = Effect.fn("auth.askPeople")(function* (request: Request, url: URL) {
  const { appOrigin } = yield* Settings;
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  const { handler } = yield* (yield* Servers).people;
  return yield* asked(() => handler(new Request(`${appOrigin}${url.pathname}`, { headers })));
});

const cached = { headers: { "Cache-Control": "public, max-age=3600" } };
/** Leaves out what better-auth could do but we do not serve. */
const served = (all: object): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(all).filter(
      ([name, value]) =>
        value !== undefined && !/^(introspection|backchannel|dpop|end_session)_/.test(name),
    ),
  );
const agentMetadata = Effect.fnUntraced(function* () {
  const server = yield* (yield* Servers).agents;
  return served(yield* asked(() => server.api.getOAuthServerConfig()));
});
export const oauthMetadata = Effect.fn("auth.oauthMetadata")(function* () {
  return Response.json(yield* agentMetadata(), cached);
});
/** Agents may look here too, so it says what both kinds of client need. */
export const openIdMetadata = Effect.fn("auth.openIdMetadata")(function* () {
  const forAgents = yield* agentMetadata();
  const server = yield* (yield* Servers).people;
  const forProjects = served(yield* asked(() => server.api.getOpenIdConfig()));
  const both = (name: string) => [
    ...new Set([forProjects, forAgents].flatMap(({ [name]: list }) => list ?? [])),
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
});
