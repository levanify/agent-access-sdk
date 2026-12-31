/** The connection to Agent Access. One per process: it remembers who people are for a minute. */
import { Context, Effect, Layer, Option, Redacted, Schedule } from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpMethod,
} from "effect/http";
import type { Api, Identity, Operation, Pass, Role, Rules } from "../api.ts";
import { isTrace, roleFrom } from "../roles.ts";
import type { Item } from "../types.ts";
import {
  type AccessFailure,
  type AccessRefused,
  type AccessUnreachable,
  failureOf,
  unreachable,
} from "./errors.ts";
import { remember } from "./remember.ts";
import { answers, isFailure } from "./schemas.ts";
import type { WaitUntil } from "./together.ts";

/** From the command `agent-access connect`. */
export interface Connection {
  /** Address of Agent Access, such as https://access.example.com. */
  readonly url: string;
  readonly id: string;
  readonly secret: Redacted.Redacted;
}

export interface Keeping {
  /**
   * For hosts that drop what a request began when it ends, such as Cloudflare Workers: give the
   * `waitUntil` of `cloudflare:workers`. One question answers all requests that ask it at that moment,
   * so without this they could wait for one that was dropped.
   */
  readonly waitUntil?: WaitUntil | undefined;
  /** In place of the `fetch` of the platform. */
  readonly fetch?: typeof fetch | undefined;
}

/** What `rules` and `roleOf` need, whoever knows the people. */
export type RulesOf = (organization: string) => Effect.Effect<Rules, AccessFailure>;

/**
 * Sent along as `x-kit-trace`, so that a gateway can join what Agent Access did with what it did itself:
 * `Effect.provideService(work, Trace, trace)`. Null sends nothing, and so does what is no trace.
 */
export const Trace = Context.Reference<string | null>("@agent-access/client/Trace", {
  defaultValue: () => null,
});

export class Access extends Context.Service<
  Access,
  {
    readonly connection: Connection;
    /** Null when there is no such person any more. `fresh` asks again now. */
    readonly identity: (
      person: string,
      options?: { readonly fresh?: boolean },
    ) => Effect.Effect<Identity | null, AccessFailure>;
    readonly rules: RulesOf;
    /** Null when the person does not allow it. */
    readonly pass: (person: string, resource: string) => Effect.Effect<Pass | null, AccessFailure>;
    /** Everything else, asked anew each time. */
    readonly call: <Name extends Operation>(
      operation: Name,
      input: Api[Name]["input"],
    ) => Effect.Effect<Api[Name]["output"], AccessFailure>;
    /** A request to its other pages. */
    readonly send: (path: string, init: RequestInit) => Effect.Effect<Response, AccessUnreachable>;
  }
>()("@agent-access/client/Access") {
  static readonly layer = (options: Connection & Keeping) =>
    Layer.effect(Access, connect(options)).pipe(Layer.provide(clientOf(options)));
}

/** The `fetch` of the platform, or the one that was given. */
const clientOf = ({ fetch }: Keeping) =>
  FetchHttpClient.layer.pipe(
    Layer.provideMerge(fetch ? Layer.succeed(FetchHttpClient.Fetch, fetch) : Layer.empty),
  );

/** Longer than that, and whoever waits for the page has left. */
const LONGEST = "10 seconds";
/**
 * Asking for these a second time takes nothing away and adds nothing that lasts. `pass` and `products`
 * make one more pass that nobody has, and it ends by itself.
 */
const READS = new Set<Operation>([
  ...(["products", "identity", "agent", "search", "describe"] as const),
  ...(["members", "rules", "reachable", "pass"] as const),
]);
const WITHOUT_BODY = new Set([204, 205, 304]);

export const connect = Effect.fnUntraced(function* (options: Connection & Keeping) {
  // The scope of `send` ends the request also while the rest of an answer is still on its way.
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);
  const connection: Connection = {
    url: options.url.replace(/\/+$/, ""),
    id: options.id,
    secret: options.secret,
  };
  const authorization = () => `Basic ${btoa(`${options.id}:${Redacted.value(options.secret)}`)}`;

  /** The whole answer, so that nobody waits for the rest of it for ever. */
  const send = Effect.fn("Access.send")(
    function* (path: string, init: RequestInit) {
      const method = (init.method ?? "GET").toUpperCase();
      // Nobody but a programmer chooses it.
      if (!HttpMethod.isHttpMethod(method)) return yield* Effect.die(`No such method: ${method}`);
      const trace = yield* Trace;
      const request = HttpClientRequest.empty.pipe(
        HttpClientRequest.setMethod(method),
        HttpClientRequest.setUrl(connection.url + path),
        HttpClientRequest.setBody(HttpBody.raw(init.body ?? undefined)),
        HttpClientRequest.setHeaders(new Headers(init.headers)),
        HttpClientRequest.setHeaders(trace && isTrace(trace) ? { "x-kit-trace": trace } : {}),
      );
      const response = yield* client.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual", ...init }),
        // What it is told about a request stays as it is.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      );
      const web = Option.getOrUndefined(HttpClientResponse.toWeb(response));
      const body = web
        ? yield* Effect.tryPromise({ try: () => web.arrayBuffer(), catch: brief })
        : yield* response.arrayBuffer;
      return new Response(WITHOUT_BODY.has(response.status) ? null : body, {
        status: response.status,
        statusText: web?.statusText ?? "",
        headers: web ? web.headers : { ...response.headers },
      });
    },
    Effect.scoped,
    Effect.catchTag("HttpClientError", ({ reason }) => Effect.fail(brief(reason.cause))),
    Effect.timeoutOrElse({
      duration: LONGEST,
      orElse: () => Effect.fail(unreachable("It took longer than ten seconds.")),
    }),
  );

  const once = Effect.fnUntraced(function* <Name extends Operation>(
    operation: Name,
    input: Api[Name]["input"],
  ) {
    const response = yield* send(`/v1/${operation}`, {
      method: "POST",
      headers: { authorization: authorization(), "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const { ok, status } = response;
    const body = yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: (cause) => unreachable(cause, status > 501),
    });
    if (ok) {
      const isAnswer = answers[operation];
      if (isAnswer(body)) return body;
      return yield* unreachable(`Its answer to ${operation} is not one.`);
    }
    // Newer servers may say something that this client does not know.
    const failure = isFailure(body) ? failureOf(body.error.code, body.error.message ?? "") : null;
    if (status >= 500 || failure?._tag !== "AccessRefused")
      return yield* unreachable(`Agent Access answered ${status}`, status > 501);
    return yield* failure;
  });

  /** Where an earlier answer is still good, that is quicker than to ask again. */
  const ask = <Name extends Operation>(operation: Name, input: Api[Name]["input"], first = true) =>
    first && READS.has(operation)
      ? Effect.retry(once(operation, input), {
          ...{ times: 1, schedule: Schedule.spaced("200 millis") },
          while: (error) => error._tag === "AccessUnreachable" && error.brief === true,
        })
      : once(operation, input);

  const { waitUntil } = options;
  const itself = (id: string) => id;
  const identities = remember({
    ...{ waitUntil, keyOf: itself },
    load: (person: string, first) => unless("not_found", ask("identity", { person }, first)),
  });
  const passes = remember({
    waitUntil,
    // As JSON, so that no text in one of the two can make it the key of another pair.
    keyOf: ({ person, resource }: Api["pass"]["input"]) => JSON.stringify([person, resource]),
    load: (asked, first) => ask("pass", asked, first),
  });
  const rules = remember({
    ...{ waitUntil, keyOf: itself },
    load: (organization: string, first) => ask("rules", { organization }, first),
  });

  return Access.of({
    connection,
    identity: (person, { fresh = false } = {}) => identities(person, fresh),
    rules: (organization) => rules(organization, false),
    // Nothing remembers a refusal, so it works as soon as the person comes back from allowing it.
    pass: (person, resource) => unless("forbidden", passes({ person, resource }, false)),
    call: (operation, input) => ask(operation, input),
    send,
  });
});

/** Null for this one refusal. */
const unless = <A, R>(
  code: AccessRefused["code"],
  effect: Effect.Effect<A, AccessFailure, R>,
): Effect.Effect<A | null, AccessFailure, R> =>
  Effect.catchTag(effect, "AccessRefused", (error) =>
    error.code === code ? Effect.succeed(null) : Effect.fail(error),
  );
const brief = (cause: unknown) => unreachable(cause, true);

/** What somebody may do with an item, or null for nothing. `identity` is null for a visitor. */
export const roleIn = Effect.fnUntraced(function* (
  rules: RulesOf,
  { organization, shares }: Item,
  identity: Identity | null,
): Effect.fn.Return<Role | null, AccessFailure> {
  const role = roleFrom(shares, identity, { sharePublicly: false });
  const open = roleFrom(shares, identity, { sharePublicly: true });
  if (role === open || !organization) return open;
  // The admins of its organization may have closed public items since this one was shared.
  return (yield* rules(organization)).sharePublicly ? open : role;
});
