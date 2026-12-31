/** Requests of Node as `Request`, and `Response` back to Node. Bodies stream in both directions. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { Console, Effect } from "effect";
import { failed } from "../errors.ts";

/**
 * Longer than a load balancer keeps an idle connection (240 s on Azure, 60 s on AWS). With the
 * 5 seconds of Node it now and then sends a request on one that we are closing, and answers 502.
 */
export const IDLE_MS = 250_000;

export interface HttpOptions {
  /** Scheme people use to reach us: a proxy ends TLS, so the socket does not know it. */
  scheme: "http:" | "https:";
  /** Believe X-Forwarded-Proto and the last X-Forwarded-For. Only behind a proxy that sets them. */
  trustProxy: boolean;
}

type Handler = (request: Request) => Promise<Response>;

/** `gone` ends when nobody waits for the answer any more. */
export const respond = Effect.fn("http.respond")(function* (
  handler: Handler,
  options: HttpOptions,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  gone: AbortSignal,
) {
  yield* exchange(handler, options, incoming, outgoing, gone).pipe(
    Effect.catchTag("SystemFailed", ({ cause }) => {
      // The visitor closed the page or the connection dropped: nobody is left to answer.
      if (outgoing.destroyed || incoming.destroyed) return Effect.void;
      return Effect.andThen(
        Console.error(`${incoming.method} failed:`, cause),
        Effect.sync(() => {
          if (outgoing.headersSent) outgoing.destroy();
          else
            outgoing.writeHead(500, { "content-type": "text/plain" }).end("Something went wrong\n");
        }),
      );
    }),
  );
});

const exchange = Effect.fnUntraced(function* (
  handler: Handler,
  options: HttpOptions,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  gone: AbortSignal,
) {
  const request = yield* Effect.try({
    try: () => toRequest(incoming, options, gone),
    catch: failed,
  });
  if (!request) {
    outgoing.writeHead(400, { "content-type": "text/plain" }).end("Bad request\n");
    return;
  }
  const response = yield* Effect.tryPromise({ try: () => handler(request), catch: failed });
  yield* send(response, incoming, outgoing);
});

/** Null when the address is not one a browser or proxy would send. */
function toRequest(
  incoming: IncomingMessage,
  { scheme, trustProxy }: HttpOptions,
  signal: AbortSignal,
): Request | null {
  const { method = "GET", url: path = "", headers: received } = incoming;
  const host = received.host ?? "";
  // Joined as text, so check both parts: "//evil.example" or "me@evil.example" would change the host.
  if (
    !path.startsWith("/") ||
    !/^[a-z0-9._-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/i.test(host)
  )
    return null;
  const proto = trustProxy ? received["x-forwarded-proto"] : undefined;
  const url = `${proto === "http" || proto === "https" ? `${proto}:` : scheme}//${host}${path}`;
  if (!URL.canParse(url) || method === "TRACE" || method === "CONNECT") return null;

  const headers = new Headers();
  for (const [name, values] of Object.entries(incoming.headersDistinct))
    for (const value of values ?? []) headers.append(name, value);
  // One address we can vouch for, whatever the client claimed.
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  headers.set(
    "x-forwarded-for",
    (trustProxy && forwarded) || (incoming.socket.remoteAddress ?? ""),
  );

  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    headers,
    signal,
    body: hasBody ? (Readable.toWeb(incoming) as ReadableStream) : null,
    duplex: "half",
  } as RequestInit);
}

const send = Effect.fnUntraced(function* (
  response: Response,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
) {
  const { body } = response;
  yield* Effect.try({
    try: () => {
      outgoing.statusCode = response.status;
      for (const [name, value] of response.headers)
        if (name !== "set-cookie") outgoing.setHeader(name, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) outgoing.setHeader("set-cookie", cookies);
    },
    catch: failed,
  });
  if (!body || incoming.method === "HEAD") {
    if (body) yield* Effect.tryPromise({ try: () => body.cancel(), catch: failed });
    outgoing.end();
    return;
  }
  yield* Effect.tryPromise({
    try: () => {
      outgoing.flushHeaders();
      return pipeline(Readable.fromWeb(body as NodeStream), outgoing);
    },
    catch: failed,
  });
});
