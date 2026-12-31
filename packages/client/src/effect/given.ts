/** What a project gives as promises. */
import { Effect } from "effect";
import { type AccessFailure, failureOf } from "./errors.ts";

/** By its name, because a program can have two copies of this package. */
export const isAccessError = (cause: unknown): cause is Error & { readonly code: string } =>
  cause instanceof Error &&
  cause.name === "AccessError" &&
  "code" in cause &&
  typeof cause.code === "string";

/** Only an `AccessError` is expected. Everything else comes out as it was. */
export const attempt = <A>(
  ask: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, AccessFailure> =>
  // Without types some give the value itself.
  Effect.promise((signal) => Promise.resolve(ask(signal))).pipe(
    Effect.catchDefect((cause) =>
      isAccessError(cause)
        ? Effect.fail(failureOf(cause.code, cause.message, cause))
        : Effect.die(cause),
    ),
  );
