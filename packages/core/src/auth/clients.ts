/**
 * Client ID metadata documents: the `client_id` is an https URL, and the JSON found there says what
 * the client is called and where it may be sent back to. better-auth stores and checks the client;
 * fetching is ours, because the URL comes from a stranger.
 */

import {
  type ClientDiscovery,
  type OAuthOptions,
  oauthClientMetadataSchema,
} from "@better-auth/oauth-provider";
import {
  isForbiddenCimdClientMetadataField,
  registerClientMetadataDocument,
} from "@better-auth/oauth-provider/internal";
import { Effect, Schema } from "effect";
import { refused } from "../errors.ts";
import { realTime } from "../host.ts";
import { readText } from "../http/body.ts";
import type { Parts } from "./better.ts";

const DISCOVERY_ID = "cimd";
const REFETCH_AFTER_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 5_000;
/** What a client says about itself is a few names and addresses. */
const MAX_BYTES = 5 * 1024;

/** The part of a registration we use. The rest is dropped, so nothing else can have an effect. */
const REGISTERED = [
  "client_name",
  "redirect_uris",
  "grant_types",
  "response_types",
  "scope",
  "application_type",
  "token_endpoint_auth_method",
  "jwks",
];

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const readRegistration = Effect.fn("clients.readRegistration")(function* (request: Request) {
  const given = yield* readText(request, MAX_BYTES).pipe(
    Effect.flatMap(decode),
    Effect.catchTags({
      SchemaError: () => Effect.succeed(null),
      BodyBroken: () => Effect.succeed(null),
    }),
  );
  if (typeof given !== "object" || given === null)
    return yield* refused("invalid", "Send the client's metadata as a JSON object.");
  // better-auth would fetch it, from inside our network and without the outbound port.
  if ("jwks_uri" in given)
    return yield* refused(
      "invalid",
      "jwks_uri is not supported. Send the keys themselves as jwks.",
    );
  return JSON.stringify(
    Object.fromEntries(Object.entries(given).filter(([name]) => REGISTERED.includes(name))),
  );
});

/** A page on a public host, written the one canonical way. The outbound port checks addresses again. */
function isDocumentUrl(clientId: string): boolean {
  if (!URL.canParse(clientId)) return false;
  const url = new URL(clientId);
  return (
    url.href === clientId &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.port &&
    url.pathname !== "/" &&
    /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(url.hostname) &&
    !/\.(localhost|local|internal)$/.test(url.hostname)
  );
}

type ClientMetadata = Parameters<typeof registerClientMetadataDocument>[2]["metadata"];

/** The document cannot be used, or could not be had. */
class DocumentRefused extends Schema.TaggedError<
  DocumentRefused,
  { readonly brand: unique symbol }
>()("DocumentRefused", { reason: Schema.String }) {}
const no = (reason: string) => new DocumentRefused({ reason });
const tried = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => no(String(cause)) });

const fetchDocument = Effect.fnUntraced(function* (outbound: Parts["outbound"], clientId: string) {
  const response = yield* tried(() =>
    outbound(
      new Request(clientId, {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    ),
  );
  if (response.status !== 200) return yield* no(`status ${response.status}`);
  const text = yield* readText(response, MAX_BYTES).pipe(
    Effect.catchTag("BodyBroken", ({ cause }) => no(String(cause))),
  );
  const given = oauthClientMetadataSchema.safeParse(
    yield* Effect.catchTag(decode(text), "SchemaError", () => no("it is no JSON")),
  );
  if (!given.success) return yield* no(given.error.message);
  const document = given.data;
  if (document.client_id !== clientId) return yield* no("client_id does not match the URL");
  const forbidden = Object.keys(document).find(isForbiddenCimdClientMetadataField);
  if (forbidden) return yield* no(`must not contain ${forbidden}`);
  const { redirect_uris } = document;
  if (!redirect_uris) return yield* no("redirect_uris is missing");
  // The schema types what is missing as undefined. What it parsed from JSON has no such field.
  return { ...document, redirect_uris } as ClientMetadata;
});

export const metadataDocuments = ({ outbound, run }: Parts): ClientDiscovery => {
  type Resolve = ClientDiscovery["resolve"];
  const resolve = Effect.fnUntraced(function* (
    ctx: Parameters<Resolve>[0],
    clientId: string,
    existing: Parameters<Resolve>[2],
  ) {
    // Only a signed-in person reaches the authorize endpoint. Anywhere else, a stranger could use
    // us to send requests, so a client nobody has met yet is simply unknown there.
    if (ctx.path !== "/oauth2/authorize") return existing;
    const now = (yield* realTime).getTime();
    if (existing && now - Number(existing.updatedAt) < REFETCH_AFTER_MS) return existing;
    if (!isDocumentUrl(clientId)) return null;
    const refuse = (reason: string) =>
      Effect.sync(() => {
        ctx.context.logger.warn(`Client metadata at ${clientId} was refused: ${reason}`);
        return null;
      });
    return yield* fetchDocument(outbound, clientId).pipe(
      Effect.flatMap((metadata) =>
        tried(() => {
          const options = ctx.context.getPlugin("oauth-provider")?.options as OAuthOptions<
            string[]
          >;
          return registerClientMetadataDocument(ctx, options, {
            metadata,
            clientId,
            clientDiscoveryId: DISCOVERY_ID,
            ...(existing && { existingClient: existing }),
          });
        }),
      ),
      Effect.map(({ client }) => client),
      Effect.catchTags({
        DocumentRefused: ({ reason }) => refuse(reason),
        AccessRefused: ({ message }) => refuse(message),
      }),
    );
  });
  return {
    id: DISCOVERY_ID,
    matches: (clientId) => clientId.startsWith("https://"),
    discoveryMetadata: { client_id_metadata_document_supported: true },
    // For clients that sign in with a key published at `jwks_uri`.
    fetchClientMetadataResource: (input, init) =>
      outbound(new Request(input, { ...init, redirect: "manual" })),
    resolve: (ctx, clientId, existing) => run(resolve(ctx, clientId, existing)),
  };
};
