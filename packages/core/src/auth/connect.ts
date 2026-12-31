/** Letting a project or an agent in: the authorization endpoint and the page where a person decides. */
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { Effect } from "effect";
import { first } from "../db/database.ts";
import { sql } from "../db/statement.ts";
import { allow } from "../directory/connections.ts";
import { organizationsOf } from "../directory/organizations.ts";
import { tooMany } from "../directory/people.ts";
import { productChoices } from "../directory/products.ts";
import { projectOf, projects } from "../directory/projects.ts";
import { chosenProducts, clientLabel, isProjectId, projectAt } from "../directory/rules.ts";
import { AGENT_SCOPES } from "../directory/types.ts";
import { Settings } from "../host.ts";
import { readForm } from "../http/form.ts";
import { redirect } from "../http/respond.ts";
import { message, page } from "./replies.ts";
import { asked, currentPerson, Servers } from "./servers.ts";
import { askToSignIn } from "./sign-in.ts";

/** What an agent asks for, as we let it ask. Or what to tell the person. */
const forAgent = Effect.fnUntraced(function* (given: URLSearchParams, person: string) {
  const query = new URLSearchParams(given);
  const all = (yield* projects()).filter((project) => project.resource);
  const wanted = query.get("resource") ?? (all.length === 1 ? all[0]?.resource : null);
  const project = projectAt(all, wanted ?? "");
  if (!project?.resource)
    return message(
      400,
      "That did not work",
      "The app did not say what it wants to use, or this server does not know it.",
    );
  const client = query.get("client_id") ?? "";
  // Its address is a document that better-auth asks us to fetch.
  if (
    client.startsWith("https://") &&
    !(yield* first(sql`SELECT 1 AS found FROM auth_oauth_client WHERE client_id = ${client}`)) &&
    (yield* tooMany("client", person, { each: 30, minutes: 60 }))
  )
    return message(
      429,
      "Too many new apps",
      "You connected many apps in a short time. Wait an hour, then try again.",
    );
  query.set("resource", project.resource);
  // Without `offline_access` a client that forgot to ask would be cut off after an hour. The
  // person can still say no: it is one of the checkboxes.
  const wants = query.get("scope")?.split(" ").filter(Boolean) ?? project.scopes;
  const offered = AGENT_SCOPES.filter(
    (scope) =>
      scope === "offline_access" || (project.scopes.includes(scope) && wants.includes(scope)),
  );
  query.set("scope", offered.join(" "));
  // Always ask, even a client allowed before: any program can use the public id of another one
  // that is answered on this computer. These are not the client's to choose, then.
  query.set("prompt", "consent");
  query.delete("max_age");
  return query;
});

export const authorize = Effect.fn("auth.authorize")(function* (request: Request, url: URL) {
  const config = yield* Settings;
  const given = new URLSearchParams(url.search);
  const signedIn = yield* currentPerson(request);
  const forProject = isProjectId(given.get("client_id") ?? "");
  if (!signedIn && !(forProject && given.get("prompt") === "none")) return askToSignIn(config, url);
  let query = given;
  if (forProject) {
    // Whoever asks to sign in again would come back here signed in, and be asked again.
    if (query.get("prompt") !== "none") query.delete("prompt");
    query.delete("max_age");
  } else {
    const changed = yield* forAgent(given, signedIn?.id ?? "");
    if (!(changed instanceof URLSearchParams)) return changed;
    query = changed;
  }
  const headers = new Headers(request.headers);
  headers.set("accept", "text/html");
  const servers = yield* Servers;
  const { handler } = yield* forProject ? servers.people : servers.agents;
  return yield* asked(() =>
    handler(new Request(`${config.appOrigin}/oauth2/authorize?${query}`, { headers })),
  );
});

/** What better-auth checked and signed before it sent the person to the consent page. */
const readConsent = Effect.fnUntraced(function* (signed: string) {
  const secret = yield* (yield* Servers).secret;
  if (!(yield* asked(() => verifyOAuthQueryParams(signed, secret)))) return null;
  const query = new URLSearchParams(signed);
  const project = yield* projectOf(query.get("resource") ?? "");
  const client = yield* first<{ id: string; name: string | null; discovery: string | null }>(
    sql`SELECT client_id AS id, name, client_discovery_id AS discovery FROM auth_oauth_client
          WHERE client_id = ${query.get("client_id")}`,
  );
  const wants = query.get("scope")?.split(" ") ?? [];
  return (
    project &&
    client && { query, project, client, scopes: AGENT_SCOPES.filter((s) => wants.includes(s)) }
  );
});
const expired = () =>
  message(400, "This page has expired", "Go back to the app and connect again.");

export const showConsent = Effect.fn("auth.showConsent")(function* (request: Request, url: URL) {
  const person = yield* currentPerson(request);
  if (!person) return askToSignIn(yield* Settings, url);
  const signed = url.search.slice(1);
  const wanted = yield* readConsent(signed);
  if (!wanted) return expired();
  const { client, project, query, scopes } = wanted;
  const organizations = yield* organizationsOf(person.id);
  const products =
    project.kind === "gateway" ? yield* productChoices(person.id, organizations) : undefined;
  if (products && !products.length)
    return message(
      403,
      "No products available",
      "Ask your organization to give you access to a product before connecting.",
    );
  return page("consent", {
    products,
    person,
    organizations,
    project,
    clientName: clientLabel(client.name),
    verifiedHost: client.discovery ? new URL(client.id).host : null,
    redirectUri: new URL(query.get("redirect_uri") ?? ""),
    scopes,
    request: signed,
  });
});

export const answerConsent = Effect.fn("auth.answerConsent")(function* (request: Request) {
  const form = yield* readForm(request);
  const person = yield* currentPerson(request);
  const signed = form.get("request") ?? "";
  const wanted = person && (yield* readConsent(signed));
  if (!wanted) return expired();
  const accepted = form.get("answer") === "allow";
  let scope: string | undefined;
  if (accepted) {
    const chosen = wanted.scopes.filter((s) => form.getAll("scope").includes(s));
    const allowed = yield* allow(person, wanted.client, {
      ...(wanted.project.kind === "gateway" && { targets: chosenProducts(form) }),
      project: wanted.project,
      organization: form.get("organization") || null,
      scopes: chosen,
      stays: chosen.includes("offline_access"),
    });
    scope = [...allowed, ...chosen.filter((s) => s === "offline_access")].join(" ");
  }
  const server = yield* (yield* Servers).agents;
  const { url } = yield* asked(() =>
    server.api.oauth2Consent({
      body: { accept: accepted, scope, oauth_query: signed },
      headers: request.headers,
    }),
  );
  return redirect(url);
});
