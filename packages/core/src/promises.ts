/**
 * The one place where promises run what is written with Effect, and where the promises of the host come
 * in. Every function that is called without Effect is here.
 */
import { AccessError } from "@agent-access/client";
import type { AccessFailure } from "@agent-access/client/effect";
import { Clock, Context, Effect, Scheduler } from "effect";
import { DatabaseFailed, GuardFailed, MailFailed } from "./errors.ts";
import { Audit, Database, Later, Mailer, RealClock, Settings } from "./host.ts";
import type { Context as Given } from "./ports.ts";

type Host = Audit | Database | Later | Mailer | RealClock | Settings;
type Failure = AccessFailure | DatabaseFailed;

/** Goes on in microtasks as promises do, also where a test has stopped the timers. */
const scheduler = new Scheduler.MixedScheduler("sync");
const real = Effect.runSync(Clock.Clock);

/** The host says what time of day it is. How long something takes is measured here. */
const clockOf = (now: () => Date): Clock.Clock => ({
  currentTimeMillisUnsafe: () => now().getTime(),
  currentTimeMillis: Effect.sync(() => now().getTime()),
  currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
  currentTimeNanos: real.currentTimeNanos,
  monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: real.monotonicTimeNanos,
  sleep: (duration) => real.sleep(duration),
});

/** What nobody expected comes back as it was. */
const errorOf = (failure: unknown): unknown => {
  if (failure instanceof DatabaseFailed) return failure.cause;
  if (failure instanceof Error && "code" in failure && "_tag" in failure) {
    const { code, message } = failure as AccessFailure;
    return new AccessError(code, message);
  }
  return failure;
};

/** Not the whole error: it can quote the address. */
const whyNotSent = (error: unknown) => {
  const { code, name } = error as { code?: string; name?: string };
  return new MailFailed({ reason: String(code ?? name ?? "unknown reason") });
};

/** What the host supplied, as the services that the server is written with. */
function servicesOf({ ports, config }: Given): Context.Context<Host> {
  const { db, audit } = ports;
  return Context.make(
    Clock.Clock,
    clockOf(() => ports.now()),
  ).pipe(
    Context.add(RealClock, real),
    Context.add(Settings, config),
    Context.add(Mailer, {
      // Asked each time, because a host may find its mail server later.
      here: Effect.sync(() => Boolean(ports.mail)),
      send: (mail) => Effect.tryPromise({ try: async () => ports.mail?.(mail), catch: whyNotSent }),
    }),
    Context.add(Database, {
      dialect: db.dialect,
      batch: (statements) =>
        Effect.tryPromise({
          try: () => db.batch(statements),
          catch: (cause) => (cause instanceof GuardFailed ? cause : new DatabaseFailed({ cause })),
        }),
    }),
    Context.add(Later, {
      after: <E, R>(work: Effect.Effect<unknown, E, R>) =>
        Effect.map(Effect.context<R>(), (context) =>
          ports.defer(start(context, Effect.mapError(work, errorOf))),
        ),
      begin: <A, R>(work: Effect.Effect<A, never, R>) =>
        Effect.map(Effect.context<R>(), (context) => {
          const running = start(context, work);
          return Effect.promise(() => running);
        }),
    }),
    Context.add(Audit, {
      told: (entry) =>
        Effect.sync(() => {
          try {
            audit?.call(ports, entry);
          } catch {
            // Failures in diagnostics cannot turn a committed request into a retry.
          }
        }),
    }),
  );
}

const start = <A, E, R>(context: Context.Context<R>, work: Effect.Effect<A, E, R>): Promise<A> =>
  Effect.runPromiseWith(context)(work, { scheduler });

/** For what has not moved yet. */
export const ask = <A>(given: Given, effect: Effect.Effect<A, Failure, Host>): Promise<A> =>
  start(servicesOf(given), Effect.mapError(effect, errorOf));
