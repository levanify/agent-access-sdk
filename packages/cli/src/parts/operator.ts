/** Agent Access, as whoever runs it reaches it from a program. */
import { ERROR_CODES, type OperatorApi, type OperatorOperation } from "@agent-access/client";
import {
  type AccessFailure,
  AccessRefused,
  AccessUnreachable,
  type ErrorCode,
} from "@agent-access/client/effect";
import { Effect, Option, Schema } from "effect";
import { failed, type SystemFailed } from "../errors.ts";
import type { Settings } from "../types.ts";

/** The operator, for our own code. */
export interface Asking {
  readonly address: string;
  readonly ask: <Name extends OperatorOperation>(
    operation: Name,
    input: OperatorApi[Name]["input"],
  ) => Effect.Effect<OperatorApi[Name]["output"], AccessFailure | SystemFailed>;
}

const PATIENCE_MS = 20_000;
const isCode = (code: unknown): code is ErrorCode =>
  typeof code === "string" && Object.hasOwn(ERROR_CODES, code);
const Refusal = Schema.Struct({
  error: Schema.Struct({
    code: Schema.declare(isCode),
    message: Schema.optionalKey(Schema.String),
  }),
});

export const operatorAt = (
  address: string,
  given: () => { ownerKey: string; fetch?: typeof fetch | undefined },
): Asking => ({
  address,
  ask: Effect.fn("operator.ask")(function* <Name extends OperatorOperation>(
    operation: Name,
    input: OperatorApi[Name]["input"],
  ) {
    const { ownerKey, fetch: fetching = fetch } = given();
    const response = yield* Effect.tryPromise({
      try: () =>
        // Without types some give the answer itself.
        Promise.resolve(
          fetching(`${address}/v1/operator/${operation}`, {
            method: "POST",
            headers: { authorization: `Bearer ${ownerKey}`, "content-type": "application/json" },
            body: JSON.stringify(input),
            redirect: "error",
            signal: AbortSignal.timeout(PATIENCE_MS),
          }),
        ),
      catch: () =>
        new AccessUnreachable({ message: `Agent Access does not answer at ${address}.` }),
    });
    const body = yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: failed,
    }).pipe(Effect.catchTag("SystemFailed", () => Effect.succeed(null)));
    if (response.ok && body) return body as OperatorApi[Name]["output"];
    const refusal = Option.getOrNull(Schema.decodeUnknownOption(Refusal)(body))?.error;
    // Older servers know no operator, and say of its address that it is not there.
    const isUnknown = operation === "server" && refusal?.code === "not_found";
    if (!refusal || isUnknown)
      return yield* new AccessUnreachable({
        message: `${address} is not an Agent Access that this command can set up. Is it an older version?`,
      });
    const { code, message = "" } = refusal;
    return yield* code === "upstream"
      ? new AccessUnreachable({ message })
      : new AccessRefused({ code, message });
  }),
});

/** Whether Agent Access takes this secret. */
export const works = Effect.fn("operator.works")(function* (address: string, settings: Settings) {
  const { AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret } = settings;
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(`${address}/v1/describe`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}` },
        body: JSON.stringify({ principals: [] }),
        signal: AbortSignal.timeout(PATIENCE_MS),
      }),
    catch: failed,
  });
  if (response.ok || response.status === 401) return response.ok;
  return yield* Effect.die(
    new Error(`Agent Access answered ${response.status} when it was asked about a secret.`),
  );
});
