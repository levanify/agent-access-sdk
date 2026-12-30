/**
 * Sign-in for a project's pages, with a session cookie of the project's own. Nothing is stored: the
 * cookie is signed, and who the person is comes from Agent Access.
 */
import type { Access } from "./access.ts";
import { base64url, bytes, createBrowser, fromJson, go, random } from "./browser.ts";
import { AccessError, type Identity } from "./contracts.ts";

export interface SignInOptions {
  access: Access;
  /** Address of the project, such as https://boards.example.com. */
  origin: string;
  /** Where these pages are. Register `{origin}{path}/callback` as the sign-in address. */
  path?: string | undefined;
  now?: (() => number) | undefined;
}

export interface SignIn {
  /** Answers `{path}/signin`, `/callback` and `/signout`. Null when the request is for something else. */
  handle(request: Request): Promise<Response | null>;
  /** Who sent this request. Null when nobody is signed in. */
  who(request: Request): Promise<Identity | null>;
  /** Sends the browser to sign in, and then back to where it was going. */
  ask(request: Request): Response;
}

const MINUTE = 60_000;
const SESSION = 7 * 24 * 60 * MINUTE;

interface Session {
  person: string;
  /** `signedOutAt` when it began. A different one means that it has ended. */
  signedOutAt: string | null;
}
interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
  to: string;
}

export function createSignIn(options: SignInOptions): SignIn {
  const { access, path = "/access", now = Date.now } = options;
  const { url: issuer, id, secret } = access.settings;
  const origin = new URL(options.origin).origin;
  const callback = `${origin}${path}/callback`;
  const browser = createBrowser({ origin, path, name: id, secret, now });
  const { seal, open } = browser;

  async function start(request: Request, url: URL): Promise<Response> {
    const [state, nonce, verifier] = [random(), random(), random()];
    const digest = await crypto.subtle.digest("SHA-256", bytes(verifier));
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
    const attempt: Attempt = {
      state,
      nonce,
      verifier,
      to: browser.ownAddress(url.searchParams.get("return")),
    };
    return go(
      `${issuer}/oauth2/authorize?${query}`,
      await seal("attempt", attempt, 15 * MINUTE, request),
    );
  }

  async function finish(request: Request, url: URL): Promise<Response> {
    const attempt = await open<Attempt>("attempt", request);
    const code = url.searchParams.get("code");
    const done = browser.forget("attempt", request);
    if (!attempt || url.searchParams.get("state") !== attempt.state) {
      // An old tab, or an address that somebody sent.
      if (await who(request)) return go("/", done);
      // Not another redirect: a browser that refuses cookies would go in circles.
      throw new AccessError(
        "invalid",
        "Signing in took too long, or your browser blocks cookies. Open the start page to try again.",
      );
    }
    if (!code)
      throw new AccessError(
        "forbidden",
        "Agent Access did not sign you in. Go back to the start page and try again.",
      );
    const person = await redeem(code, attempt);
    const identity = await access.identity(person, { fresh: true });
    if (!identity) throw new AccessError("forbidden", "This account was just removed.");
    const session: Session = { person, signedOutAt: identity.signedOutAt };
    return go(attempt.to, [...done, ...(await seal("session", session, SESSION, request))]);
  }

  /** The id of whoever signed in. */
  async function redeem(code: string, { verifier, nonce }: Attempt): Promise<string> {
    const failed = new AccessError("upstream", "Signing in did not work. Try again.");
    const response = await access.fetch("/oauth2/token", {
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
    if (!response.ok) throw failed;
    const { id_token: token } = (await response.json()) as { id_token?: string };
    const claims = fromJson(token?.split(".")[1]);
    if (!claims) throw failed;
    // It came straight from Agent Access, so its signature adds nothing (OpenID Connect 3.1.3.7).
    const right =
      claims.iss === issuer &&
      claims.aud === id &&
      claims.nonce === nonce &&
      typeof claims.exp === "number" &&
      claims.exp * 1000 > now() - MINUTE;
    if (!right || typeof claims.sub !== "string") throw failed;
    return claims.sub;
  }

  async function who(request: Request): Promise<Identity | null> {
    const session = await open<Session>("session", request);
    if (!session) return null;
    let identity = await access.identity(session.person);
    // What we remember is from before this session, which began on another of the project's servers.
    if (identity && (identity.signedOutAt ?? "") < (session.signedOutAt ?? ""))
      identity = await access.identity(session.person, { fresh: true });
    return identity?.signedOutAt === session.signedOutAt ? identity : null;
  }

  return {
    who,
    async handle(request) {
      const url = new URL(request.url);
      if (!url.pathname.startsWith(`${path}/`)) return null;
      switch (`${request.method} ${url.pathname.slice(path.length)}`) {
        case "GET /signin":
          return start(request, url);
        case "GET /callback":
          return finish(request, url);
        case "POST /signout":
          // Only our own pages: SameSite lets a neighbouring subdomain send our cookie.
          if (request.headers.get("origin") !== origin)
            throw new AccessError("forbidden", "Open the page again and sign out there.");
          return go("/", browser.forget("session", request));
        default:
          return null;
      }
    },
    ask: browser.ask,
  };
}
