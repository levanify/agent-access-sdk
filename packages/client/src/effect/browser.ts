/** What every way of signing in needs: signed cookies, safe redirects, and a small page. */
import { Clock, Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { refused } from "./errors.ts";

export interface Browser {
  /**
   * `kind` is signed too, so that one cookie cannot be passed off as another. A large value takes
   * several cookies, and those of the one before that are not needed any more go.
   */
  readonly seal: (
    kind: string,
    value: object,
    lifetime: number,
    request: Request,
  ) => Effect.Effect<string[]>;
  /** What was sealed, for a schema to look at. Null for anything else. */
  readonly open: (kind: string, request: Request) => Effect.Effect<Record<string, unknown> | null>;
  readonly forget: (kind: string, request: Request) => string[];
  /**
   * Only a place on this project, whatever the address says. In full, because a path such as
   * `/.//evil.example` is harmless as part of an address and leads away when it is sent alone.
   */
  readonly ownAddress: (to: string | null) => string;
  /** Sends the browser to sign in, and then back to where it was going. */
  readonly ask: (request: Request) => Response;
}

/** Browsers drop a cookie without a word when it is longer than 4096 characters with its name. */
const LONGEST_COOKIE = 3_800;
/** Marks what is compressed. The rest is read as before, so that nobody is signed out by an update. */
const COMPRESSED = "~";

export function createBrowser(options: {
  readonly origin: string;
  /** Where the pages for signing in are. */
  readonly path: string;
  /** Projects on one computer share cookies whatever their port is, so each has a name of its own. */
  readonly name: string;
  readonly secret: string;
}): Browser {
  const { path, name } = options;
  const origin = new URL(options.origin).origin;
  const secure = origin.startsWith("https:");
  const cookieName = (kind: string) => `${secure ? "__Host-" : ""}${name}-${kind}`;
  const key = hmacKey(`cookies of ${name}:${options.secret}`);
  const cookie = (name: string, value: string, seconds: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;

  /** The first has the plain name, and says how many there are when it is not alone. */
  const nameOf = (kind: string, at: number) => cookieName(kind) + (at ? `.${at}` : "");
  const read = (request: Request, name: string) =>
    request.headers
      .get("cookie")
      ?.split(/;\s*/)
      .find((each) => each.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  function forgetFrom(first: number, kind: string, request: Request): string[] {
    const gone: string[] = [];
    for (let at = first; read(request, nameOf(kind, at)) !== undefined; at++)
      gone.push(cookie(nameOf(kind, at), "", 0));
    return gone;
  }

  return {
    seal: Effect.fnUntraced(function* (kind, value, lifetime, request) {
      const until = (yield* Clock.currentTimeMillis) + lifetime;
      const plain = bytes(JSON.stringify({ ...value, kind, until }));
      let body = base64url(plain);
      if (body.length > LONGEST_COOKIE)
        body = COMPRESSED + base64url(yield* through(plain, new CompressionStream("deflate-raw")));
      const text = `${body}.${yield* sign(yield* key, body)}`;
      const parts = text.match(new RegExp(`.{1,${LONGEST_COOKIE}}`, "g")) ?? [];
      if (parts.length > 1) parts[0] = `${parts.length}!${parts[0]}`;
      return [
        ...parts.map((part, at) => cookie(nameOf(kind, at), part, lifetime / 1000)),
        ...forgetFrom(parts.length, kind, request),
      ];
    }),
    open: Effect.fnUntraced(function* (kind, request) {
      const first = read(request, nameOf(kind, 0)) ?? "";
      const [, count = "1", start = first] = /^(\d{1,2})!(.*)$/.exec(first) ?? [];
      const parts = Array.from({ length: Number(count) }, (_, at) =>
        at ? read(request, nameOf(kind, at)) : start,
      );
      const [body = "", signature = ""] = parts.join("").split(".");
      if (!(yield* isSigned(yield* key, body, signature))) return null;
      const packed = body.startsWith(COMPRESSED) && fromBase64url(body.slice(1));
      const value = fromJson(
        packed ? base64url(yield* through(packed, new DecompressionStream("deflate-raw"))) : body,
      );
      return value?.kind === kind && Number(value.until) > (yield* Clock.currentTimeMillis)
        ? value
        : null;
    }),
    forget: (kind, request) => [cookie(nameOf(kind, 0), "", 0), ...forgetFrom(1, kind, request)],
    ownAddress(to) {
      const url = to?.startsWith("/") && URL.canParse(to, origin) ? new URL(to, origin) : null;
      if (url?.origin !== origin || url.pathname.startsWith(`${path}/`)) return `${origin}/`;
      return origin + url.pathname + url.search + url.hash;
    },
    ask: (request) => askToSignIn(path, request),
  };
}

export function askToSignIn(path: string, request: Request): Response {
  const { pathname, search } = new URL(request.url);
  const to = request.method === "GET" ? pathname + search : "/";
  return go(`${path}/signin?return=${encodeURIComponent(to)}`);
}

/** SameSite lets a neighbouring subdomain send our cookie, and any page can send a form. */
export const fromOurPage = (
  request: Request,
  origin: string,
  problem = `Open the page again at ${origin} and try there.`,
) =>
  request.headers.get("origin") === origin
    ? Effect.void
    : Effect.fail(refused("forbidden", problem));

/** The token that an agent sent. */
export const bearerOf = (request: Request) =>
  /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

export function go(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const each of cookies) headers.append("set-cookie", each);
  return new Response(null, { status: 303, headers });
}

const through = (data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream) =>
  Effect.promise(() =>
    new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer(),
  ).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

const STYLE =
  ":root{color-scheme:light dark}body{max-width:24rem;margin:15vh auto;padding:0 1rem;font:1rem/1.5 system-ui}h1{font-size:1.5rem}input,button{box-sizing:border-box;width:100%;min-height:2.75rem;margin-top:.5rem;padding:.375rem .75rem;font:inherit}[role=alert]{font-weight:600}";
/** `body` is HTML. Whatever did not come from us goes through `escaped` first. */
export const page = (status: number, title: string, body: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escaped(title)}</title><style>${STYLE}</style></head><body><main><h1>${escaped(title)}</h1>${body}</main></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "same-origin",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    },
  );
export const escaped = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

export const bytes = (text: string) => new TextEncoder().encode(text);
export const random = Effect.sync(() => base64url(SecureRandom.randomBytesUnsafe(32)));
export const base64url = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
export function fromBase64url(text = ""): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}
/** An object that was written as JSON and then as base64url. Null for anything else. */
export function fromJson(text = ""): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(
      new TextDecoder().decode(fromBase64url(text) ?? new Uint8Array()),
    );
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { ...value }
      : null;
  } catch {
    return null;
  }
}

/** The same for everybody after the first. A key that is still being made is not waited for. */
export function hmacKey(secret: string): Effect.Effect<CryptoKey> {
  let made: CryptoKey | null = null;
  const make = Effect.promise(() =>
    crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      ...(["sign", "verify"] as const),
    ]),
  );
  return Effect.suspend(() =>
    made
      ? Effect.succeed(made)
      : Effect.tap(make, (key) =>
          Effect.sync(() => {
            made = key;
          }),
        ),
  );
}
export const sign = (key: CryptoKey, text: string) =>
  Effect.promise(() => crypto.subtle.sign("HMAC", key, bytes(text))).pipe(
    Effect.map((signature) => base64url(new Uint8Array(signature))),
  );
/** Takes the same time whatever is wrong with the signature. */
export const isSigned = Effect.fnUntraced(function* (
  key: CryptoKey,
  text: string,
  signature: string,
) {
  const given = fromBase64url(signature);
  if (!text || !given) return false;
  return yield* Effect.promise(() => crypto.subtle.verify("HMAC", key, given, bytes(text)));
});
