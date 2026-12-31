/**
 * Signing in, the OpenID Connect provider for projects, and the OAuth 2.1 server for agents. Both
 * servers answer at the same addresses; a client's id says which one it belongs to.
 */
import type { AccessFailure } from "@agent-access/client/effect";
import { Effect } from "effect";
import type { DatabaseFailed, SignInFailed, SignInRefused } from "../errors.ts";
import type { Host } from "../host.ts";
import type { Shown } from "../portal/shown.ts";
import type { Config, Ports } from "../ports.ts";
import { answerConsent, authorize, showConsent } from "./connect.ts";
import { answerInvitation, showInvitation } from "./invitation.ts";
import {
  consentPage,
  forgotPage,
  invitationPage,
  linkPage,
  messagePage,
  signInPage,
} from "./pages.tsx";
import { askPeople, forward, oauthMetadata, openIdMetadata } from "./programs.ts";
import { message, type Page, type PageName, type Pages, type Reply } from "./replies.ts";
import type { Servers } from "./servers.ts";
import {
  answerLink,
  askForLink,
  comeBack,
  hasPasswords,
  showForgot,
  showLink,
  showSignIn,
  signIn,
  signInOutside,
  signOut,
} from "./sign-in.ts";

const METHODS = ["GET", "POST"] as const;
type Handler = (
  request: Request,
  url: URL,
) => Effect.Effect<
  Reply,
  AccessFailure | DatabaseFailed | SignInFailed | SignInRefused,
  Host | Servers
>;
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
const TRY_AGAIN = "Go back to where you started and try again.";
const showError: Handler = (_, url) => {
  const error = url.searchParams.get("error") ?? "";
  // Only our own words: the address could have been written by anyone.
  const why = Object.hasOwn(ERRORS, error) && ERRORS[error];
  return Effect.succeed(message(400, "That did not work", why || TRY_AGAIN));
};

/** By path. `*` stands for a token. */
const routesOf = (config: Config, canMail: boolean): Record<string, Route> => ({
  "/signin": { GET: showSignIn, POST: signIn },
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
  ...Object.fromEntries(
    config.providers.flatMap(({ id }) => [
      [`/signin/with/${id}`, { GET: signInOutside(id) }],
      [`/callback/${id}`, { GET: comeBack }],
    ]),
  ),
  ...(hasPasswords(config) &&
    canMail && { "/signin/forgot": { GET: showForgot, POST: askForLink } }),
});

const DRAW: { [Name in PageName]: (given: Pages[Name]) => Shown } = {
  signIn: signInPage,
  forgot: forgotPage,
  link: linkPage,
  invitation: invitationPage,
  consent: consentPage,
  message: ({ status, title, message }) => messagePage(status, title, message),
};
const draw = <Name extends PageName>({ name, given }: Page<Name>) => DRAW[name](given);

const isMethod = (method: string): method is "GET" | "POST" =>
  METHODS.some((each) => each === method);

const answer = (route: Route, request: Request, url: URL) => {
  if (route.program && request.method === "OPTIONS")
    return Effect.succeed(new Response(null, { status: 204 }));
  const handler = isMethod(request.method) && route[request.method];
  if (!handler)
    return Effect.succeed(
      new Response(null, {
        status: 405,
        headers: { Allow: METHODS.filter((method) => route[method]).join(", ") },
      }),
    );
  const no = ({ status, message }: { status: number; message: string }) => {
    if (!route.program) return Effect.succeed(messagePage(status, "That did not work", message));
    const refused =
      url.pathname === "/oauth2/register" ? "invalid_client_metadata" : "invalid_request";
    return Effect.succeed(
      Response.json(
        { error: status < 500 ? refused : "server_error", error_description: message },
        { status },
      ),
    );
  };
  return handler(request, url).pipe(
    Effect.map((reply) => (reply instanceof Response ? reply : draw(reply))),
    Effect.catchTags({
      AccessRefused: no,
      AccessUnreachable: no,
      SignInRefused: ({ status }) => no({ status, message: TRY_AGAIN }),
    }),
  );
};

/** The addresses for signing in. Which ones there are goes by the settings. */
export function createAuth({ ports, config }: { ports: Pick<Ports, "mail">; config: Config }) {
  const routes = routesOf(config, Boolean(ports.mail));
  const routeOf = (path: string) => (Object.hasOwn(routes, path) ? routes[path] : undefined);
  return {
    routes,
    /** Null when the address is not one of these. */
    handle: Effect.fn("auth")(function* (request: Request) {
      const url = new URL(request.url);
      const route = routeOf(url.pathname) ?? routeOf(url.pathname.replace(/[^/]+$/, "*"));
      if (!route) return null;
      const response = yield* answer(route, request, url);
      if (route.program && response instanceof Response)
        for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
      return response;
    }),
  };
}
export type Auth = ReturnType<typeof createAuth>;
