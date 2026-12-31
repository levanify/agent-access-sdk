/**
 * Sends one request from a server that may sit next to private systems. The name is resolved here,
 * every address is checked, and the connection goes to a checked address, so a name that changes
 * its answer between the check and the connection gains nothing.
 */
import { promises as dns, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { AccessUnreachable } from "@agent-access/client/effect";
import { Effect, Result } from "effect";
import { failed, type SystemFailed } from "../errors.ts";
import { isPublicAddress } from "./addresses.ts";

const refused = (message: string) => new AccessUnreachable({ message });

/** `allowed`: hosts of tests, which may be private. */
export const outbound = Effect.fn("outbound")(function* (
  request: Request,
  allowed: readonly string[],
) {
  const url = new URL(request.url);
  if (url.protocol !== "https:" || request.method !== "GET")
    return yield* refused("Only GET requests to https:// addresses are allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // The system decides how long a lookup takes, and it does not know the signal.
  const addresses = yield* Effect.raceFirst(
    Effect.tryPromise({ try: () => dns.lookup(host, { all: true }), catch: failed }),
    stopped(request.signal),
  );
  if (!allowed.includes(host) && !addresses.every(({ address }) => isPublicAddress(address)))
    return yield* refused(
      `${host} leads to a private or reserved network address, which sources cannot fetch from.`,
    );
  return yield* send(request, url, host, addresses);
});

/** Fails when the one who asked no longer waits. */
const stopped = (signal: AbortSignal) =>
  Effect.callback<never, SystemFailed>((resume) => {
    const stop = () => resume(Effect.fail(failed(signal.reason)));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });

function send(request: Request, url: URL, host: string, addresses: LookupAddress[]) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.set("accept-encoding", "gzip, br");
  const lookup: LookupFunction = (_host, { all }, callback) => {
    const [first] = addresses;
    if (all || !first) callback(null, addresses);
    else callback(null, first.address, first.family);
  };
  return Effect.callback<Response, SystemFailed>((resume) => {
    httpsRequest(
      {
        host,
        port: url.port || 443,
        path: url.pathname + url.search,
        headers: Object.fromEntries(headers),
        servername: isIP(host) ? "" : host,
        lookup,
        // Never a pooled connection, which might have been opened without the check above.
        agent: false,
        signal: request.signal,
      },
      (message) => {
        const response = Result.try({ try: () => toResponse(message), catch: failed });
        if (Result.isFailure(response)) message.destroy();
        resume(Effect.fromResult(response));
      },
    )
      .on("error", (error) => resume(Effect.fail(failed(error))))
      .end();
  });
}

function toResponse(message: IncomingMessage): Response {
  const headers = new Headers();
  for (const [name, values] of Object.entries(message.headersDistinct))
    for (const value of values ?? []) headers.append(name, value);
  const status = message.statusCode ?? 0;
  if ([204, 205, 304].includes(status)) {
    message.resume();
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(decoded(message, headers)) as ReadableStream, {
    status,
    headers,
  });
}

/** Undo the content encoding, as `fetch` does. */
function decoded(message: IncomingMessage, headers: Headers): Readable {
  const encoding = headers.get("content-encoding")?.toLowerCase();
  const decoder =
    encoding === "gzip" || encoding === "x-gzip"
      ? createGunzip()
      : encoding === "br"
        ? createBrotliDecompress()
        : encoding === "deflate"
          ? createInflate()
          : null;
  if (!decoder) return message;
  headers.delete("content-encoding");
  headers.delete("content-length");
  // `pipe` alone would leave either side open when the other one fails or is cancelled.
  message.on("error", (error) => decoder.destroy(error));
  decoder.on("close", () => message.destroy());
  return message.pipe(decoder);
}
