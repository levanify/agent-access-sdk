/**
 * Sign-in for a project's pages, with a session cookie of the project's own. Nothing is stored: the
 * cookie is signed, and who the person is comes from Agent Access.
 */
import { Clock, Effect, Option, Redacted, Schema } from "effect";
import type { Identity } from "../api.ts";
import type { Access } from "./access.ts";
import { base64url, bytes, createBrowser, fromJson, fromOurPage, go, random } from "./browser.ts";
import { type AccessFailure, failureOf, refused } from "./errors.ts";

export interface SignIn {
  /** Answers `{path}/signin`, `/callback` and `/signout`. Null when the request is for something else. */
  readonly handle: (request: Request) => Effect.Effect<Response | null, AccessFailure>;
  /** Who sent this request. Null when nobody is signed in. */
  readonly who: (request: Request) => Effect.Effect<Identity | null, AccessFailure>;
  /** Sends the browser to sign in, and then back to where it was going. */
  readonly ask: (request: Request) => Response;
}

const MINUTE = 60_000;
const SESSION = 7 * 24 * 60 * MINUTE;

const Session = Schema.Struct({
  person: Schema.String,
  /** `signedOutAt` when it began. A different one means that it has ended. */
  signedOutAt: Schema.NullOr(Schema.String),
});
const Attempt = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  verifier: Schema.String,
  to: Schema.String,
});
const sessionIn = Schema.decodeUnknownOption(Session);
const attemptIn = Schema.decodeUnknownOption(Attempt);
const tokenIn = Schema.decodeUnknownOption(Schema.Struct({ id_token: Schema.String }));

export function createSignIn(options: {
  readonly access: Access["Service"];
  /** Address of the project, such as https://boards.example.com. */
  readonly origin: string;
  /** Where these pages are. Register `{origin}{path}/callback` as the sign-in address. */
  readonly path: string;
}): SignIn {
  const { access, path } = options;
  const { url: issuer, id } = access.connection;
  const secret = Redacted.value(access.connection.secret);
  const origin = new URL(options.origin).origin;
  const callback = `${origin}${path}/callback`;
  const browser = createBrowser({ origin, path, name: id, secret });
  const { seal, open } = browser;

  const start = Effect.fnUntraced(function* (request: Request, url: URL) {
    const [state, nonce, verifier] = [yield* random, yield* random, yield* random];
    const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes(verifier)));
    const query = new URLSearchParams({
      client_id: id,
      redirect_uri: callback,
      response_type: "code",
      scope: "openid",
      state,
      nonce,
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: "S256",
    });
    const attempt: typeof Attempt.Type = {
      state,
      nonce,
      verifier,
      to: browser.ownAddress(url.searchParams.get("return")),
    };
    return go(
      `${issuer}/oauth2/authorize?${query}`,
      yield* seal("attempt", attempt, 15 * MINUTE, request),
    );
  });

  const finish = Effect.fnUntraced(function* (request: Request, url: URL) {
    const attempt = Option.getOrNull(attemptIn(yield* open("attempt", request)));
    const code = url.searchParams.get("code");
    const done = browser.forget("attempt", request);
    if (!attempt || url.searchParams.get("state") !== attempt.state) {
      // An old tab, or an address that somebody sent.
      if (yield* who(request)) return go("/", done);
      // Not another redirect: a browser that refuses cookies would go in circles.
      return yield* refused(
        "invalid",
        "Signing in took too long, or your browser blocks cookies. Open the start page to try again.",
      );
    }
    if (!code)
      return yield* refused(
        "forbidden",
        "Agent Access did not sign you in. Go back to the start page and try again.",
      );
    const { person, after } = yield* redeem(code, attempt);
    const identity = yield* access.identity(person, { fresh: true });
    if (!identity) return yield* refused("forbidden", "This account was just removed.");
    // With what the token says, a sign-out between the two answers ends this session at once.
    const signedOutAt = after === undefined ? identity.signedOutAt : after;
    const session: typeof Session.Type = { person, signedOutAt };
    return go(attempt.to, [...done, ...(yield* seal("session", session, SESSION, request))]);
  });

  /** Whoever signed in, and after which sign-out. Older servers leave that open. */
  const redeem = Effect.fnUntraced(function* (
    code: string,
    { verifier, nonce }: typeof Attempt.Type,
  ) {
    const failed = failureOf("upstream", "Signing in did not work. Try again.");
    const response = yield* access.send("/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: id,
        client_secret: secret,
        redirect_uri: callback,
        code_verifier: verifier,
        code,
      }).toString(),
    });
    if (!response.ok) return yield* failed;
    const answer = yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: () => failed,
    });
    const token = Option.getOrNull(tokenIn(answer));
    const claims = fromJson(token?.id_token.split(".")[1]);
    if (!claims) return yield* failed;
    // It came straight from Agent Access, so its signature adds nothing (OpenID Connect 3.1.3.7).
    const right =
      claims.iss === issuer &&
      claims.aud === id &&
      claims.nonce === nonce &&
      typeof claims.exp === "number" &&
      claims.exp * 1000 > (yield* Clock.currentTimeMillis) - MINUTE;
    if (!right || typeof claims.sub !== "string") return yield* failed;
    const { sub: person, signed_out_at: after } = claims;
    return { person, after: after === null || typeof after === "string" ? after : undefined };
  });

  const who = Effect.fn("People.who")(function* (request: Request) {
    const session = Option.getOrNull(sessionIn(yield* open("session", request)));
    if (!session) return null;
    let identity = yield* access.identity(session.person);
    // What we remember is from before this session, which began on another of the project's servers.
    if (identity && (identity.signedOutAt ?? "") < (session.signedOutAt ?? ""))
      identity = yield* access.identity(session.person, { fresh: true });
    return identity?.signedOutAt === session.signedOutAt ? identity : null;
  });

  return {
    who,
    handle: Effect.fnUntraced(function* (request) {
      const url = new URL(request.url);
      if (!url.pathname.startsWith(`${path}/`)) return null;
      switch (`${request.method} ${url.pathname.slice(path.length)}`) {
        case "GET /signin":
          return yield* start(request, url);
        case "GET /callback":
          return yield* finish(request, url);
        case "POST /signout":
          yield* fromOurPage(request, origin, "Open the page again and sign out there.");
          return go("/", browser.forget("session", request));
        default:
          return null;
      }
    }),
    ask: browser.ask,
  };
}
