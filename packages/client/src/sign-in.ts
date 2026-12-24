/**
 * Sign-in for a project's pages, with a session cookie of the project's own. Nothing is stored: the
 * cookie is signed, and who the person is comes from Agent Access.
 */
import type { Access } from "./access.ts";
import { AccessError, type Identity } from "./contracts.ts";

export interface SignInOptions {
  access: Access;
  /** Address of the project, such as https://boards.example.com. */
  origin: string;
  /** Where these pages are. Register `{origin}{path}/callback` as the sign-in address. */
  path?: string;
  now?: () => number;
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
  const secure = origin.startsWith("https:");
  const callback = `${origin}${path}/callback`;
  // Projects on one computer share cookies whatever their port is, so each has a name of its own.
  const cookieName = (kind: string) => `${secure ? "__Host-" : ""}${id}-${kind}`;
  const key = crypto.subtle.importKey(
    ...(["raw", bytes(`cookies of ${id}:${secret}`)] as const),
    ...([{ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]] as const),
  );
  // Reported where it is used.
  key.catch(() => {});

  /** `kind` is signed too, so that one cookie cannot be passed off as another. */
  async function seal(kind: string, value: object, lifetime: number): Promise<string> {
    const body = base64url(bytes(JSON.stringify({ ...value, kind, until: now() + lifetime })));
    const signature = await crypto.subtle.sign("HMAC", await key, bytes(body));
    return cookie(kind, `${body}.${base64url(new Uint8Array(signature))}`, lifetime / 1000);
  }
  async function open<Value>(kind: string, request: Request): Promise<Value | null> {
    const name = `${cookieName(kind)}=`;
    const found = request.headers.get("cookie")?.split(/;\s*/);
    const [body, signature] =
      found
        ?.find((each) => each.startsWith(name))
        ?.slice(name.length)
        .split(".") ?? [];
    const signed = fromBase64url(signature);
    const text = fromBase64url(body);
    if (!body || !signed || !text) return null;
    if (!(await crypto.subtle.verify("HMAC", await key, signed, bytes(body)))) return null;
    const value = JSON.parse(new TextDecoder().decode(text)) as { kind: string; until: number };
    return value.kind === kind && value.until > now() ? (value as Value) : null;
  }
  const cookie = (kind: string, value: string, seconds: number) =>
    `${cookieName(kind)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;

  /**
   * Only a place on this project, whatever the address says. In full, because a path such as
   * `/.//evil.example` is harmless as part of an address and leads away when it is sent alone.
   */
  function ownAddress(to: string | null): string {
    const url = to?.startsWith("/") && URL.canParse(to, origin) ? new URL(to, origin) : null;
    if (url?.origin !== origin || url.pathname.startsWith(`${path}/`)) return `${origin}/`;
    return origin + url.pathname + url.search;
  }
  const go = (location: string, cookies: string[]) => {
    const headers = new Headers({ location, "cache-control": "no-store" });
    for (const each of cookies) headers.append("set-cookie", each);
    return new Response(null, { status: 303, headers });
  };

  async function start(url: URL): Promise<Response> {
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
      to: ownAddress(url.searchParams.get("return")),
    };
    return go(`${issuer}/oauth2/authorize?${query}`, [await seal("attempt", attempt, 15 * MINUTE)]);
  }

  async function finish(request: Request, url: URL): Promise<Response> {
    const attempt = await open<Attempt>("attempt", request);
    const code = url.searchParams.get("code");
    const done = cookie("attempt", "", 0);
    if (!attempt || url.searchParams.get("state") !== attempt.state) {
      // An old tab, or an address that somebody sent.
      if (await who(request)) return go("/", [done]);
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
    return go(attempt.to, [done, await seal("session", session, SESSION)]);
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
    const payload = fromBase64url(token?.split(".")[1]);
    if (!payload) throw failed;
    const claims = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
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
          return start(url);
        case "GET /callback":
          return finish(request, url);
        case "POST /signout":
          // Only our own pages: SameSite lets a neighbouring subdomain send our cookie.
          if (request.headers.get("origin") !== origin)
            throw new AccessError("forbidden", "Open the page again and sign out there.");
          return go("/", [cookie("session", "", 0)]);
        default:
          return null;
      }
    },
    ask(request) {
      const { pathname, search } = new URL(request.url);
      const to = request.method === "GET" ? pathname + search : "/";
      return go(`${path}/signin?return=${encodeURIComponent(to)}`, []);
    },
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const base64url = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
function fromBase64url(text = ""): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}
