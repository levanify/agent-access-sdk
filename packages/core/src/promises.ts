/**
 * The one place where promises run what is written with Effect, and where the promises of the host come
 * in. Every function that is called without Effect is here.
 */
import { AccessError } from "@agent-access/client";
import { AccessRefused, AccessUnreachable } from "@agent-access/client/effect";
import { Cause, Clock, Context, Effect, Exit, Result, Scheduler } from "effect";
import { broken, route, secured } from "./access.ts";
import * as better from "./auth/better.ts";
import { createAuth } from "./auth/index.ts";
import { Servers } from "./auth/servers.ts";
import { configOf, type Env } from "./config.ts";
import * as database from "./db/database.ts";
import { migrate as bringUpToDate } from "./db/migrate.ts";
import { hasOpenInvitation } from "./directory/invitations.ts";
import * as errors from "./errors.ts";
import { DatabaseFailed, MailFailed, SignInFailed } from "./errors.ts";
import { Audit, Database, type Host, Later, Mailer, RealClock, Settings } from "./host.ts";
import * as places from "./places.ts";
import type { Config, Context as Given, Ports, Sql, Statement } from "./ports.ts";
import * as tokens from "./tokens.ts";

/** Drivers throw this when the CHECK on `guards` fails, whatever their database calls that error. */
export class GuardFailed extends Error {
  override name = "GuardFailed";
}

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
const causeOf = (failure: unknown): unknown =>
  failure instanceof DatabaseFailed || failure instanceof SignInFailed ? failure.cause : failure;
/** A refusal, as the class that everybody without Effect knows. */
const errorOf = (failure: unknown): unknown =>
  failure instanceof AccessRefused || failure instanceof AccessUnreachable
    ? new AccessError(failure.code, failure.message)
    : causeOf(failure);

/** Not the whole error: it can quote the address. */
const whyNotSent = (error: unknown) => {
  const { code, name } = error as { code?: string; name?: string };
  return new MailFailed({ reason: String(code ?? name ?? "unknown reason") });
};

/** Rejects with the error as it was, or as `to` has it. */
const start = <A, E, R>(
  context: Context.Context<R>,
  work: Effect.Effect<A, E, R>,
  to: (failure: unknown) => unknown = causeOf,
): Promise<A> =>
  Effect.runPromiseExitWith(context)(work, { scheduler }).then((exit) =>
    Exit.isSuccess(exit) ? exit.value : Promise.reject(to(Cause.squash(exit.cause))),
  );

/** Every port is looked up when it is used, because a host may replace one later. */
const databaseOf = (host: { readonly db: Sql }) =>
  Context.make(Database, {
    get dialect() {
      return host.db.dialect;
    },
    batch: (statements) =>
      Effect.tryPromise({
        // Without types some give the value itself. The same goes for the other ports.
        try: () => Promise.resolve(host.db.batch(statements)),
        catch: (cause) =>
          cause instanceof GuardFailed || cause instanceof errors.GuardFailed
            ? new errors.GuardFailed({ cause })
            : new DatabaseFailed({ cause }),
      }),
  });

/** What the host supplied, as the services that the server is written with. */
function servicesOf({ ports, config }: Given): Context.Context<Host> {
  return databaseOf(ports).pipe(
    Context.add(
      Clock.Clock,
      clockOf(() => ports.now()),
    ),
    Context.add(RealClock, real),
    Context.add(Settings, config),
    Context.add(Mailer, {
      // Asked each time, because a host may find its mail server later.
      here: Effect.sync(() => Boolean(ports.mail)),
      send: (mail) =>
        Effect.tryPromise({ try: () => Promise.resolve(ports.mail?.(mail)), catch: whyNotSent }),
    }),
    Context.add(Later, {
      after: <E, R>(work: Effect.Effect<unknown, E, R>) =>
        Effect.map(Effect.context<R>(), (context) => ports.defer(start(context, work, errorOf))),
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
            ports.audit?.(entry);
          } catch {
            // Failures in diagnostics cannot turn a committed request into a retry.
          }
        }),
    }),
  );
}

const partsOf = (given: Given, secret: string) => {
  const { ports, config } = given;
  const host = servicesOf(given);
  const run: better.Run = (work) => start(host, work);
  return {
    ...{ config, secret, run },
    outbound: (request: Request) => Promise.resolve(ports.outbound(request)),
    defer: (work: Promise<unknown>) => ports.defer(work),
  };
};
type MayJoin = better.Parts["mayJoin"];
export const agentServer = (given: Given, secret: string, mayJoin: MayJoin) =>
  better.agentServer({ ...partsOf(given, secret), mayJoin });
export const projectServer = (given: Given, secret: string) =>
  better.projectServer(partsOf(given, secret));
export const providerServer = (given: Given, secret: string, mayJoin: MayJoin) =>
  better.providerServer({ ...partsOf(given, secret), mayJoin });
export const authSecret = (config: Config) => Effect.runPromise(better.authSecret(config));

/**
 * Started on first use. Only a finished one is shared: on Workers a request cannot wait for work
 * that another request began, so requests that arrive before that each start their own.
 */
const lazy = <S extends { $context: Promise<unknown> }>(
  config: Config,
  make: (secret: string) => S,
) => {
  let ready: S | undefined;
  return Effect.gen(function* () {
    if (ready) return ready;
    const server = make(yield* better.authSecret(config));
    yield* Effect.tryPromise({
      try: () => server.$context,
      catch: (cause) => new SignInFailed({ cause }),
    });
    ready = server;
    return server;
  });
};

function serversOf(given: Given, host: Context.Context<Host>) {
  const { config } = given;
  const mayJoin = (email: string) => start(host, hasOpenInvitation(email));
  return Context.make(Servers, {
    agents: lazy(config, (secret) => agentServer(given, secret, mayJoin)),
    people: lazy(config, (secret) => projectServer(given, secret)),
    outside: lazy(config, (secret) => providerServer(given, secret, mayJoin)),
    secret: better.authSecret(config),
  });
}

export function createAccess(
  ports: Ports,
  config: Config,
): (request: Request) => Promise<Response> {
  const host = servicesOf({ ports, config });
  const services = Context.merge(host, serversOf({ ports, config }, host));
  const auth = createAuth({ ports, config });
  return (request) =>
    start(
      services,
      route(request, auth).pipe(
        Effect.catchCause((cause) => broken(errorOf(Cause.squash(cause)))),
        Effect.flatMap(secured),
      ),
    );
}

/** For programs that are neither projects nor agents. */
type Place = (given: Given, request: Request) => Promise<Response>;
export const PLACES: Record<string, Place> = Object.fromEntries(
  Object.entries(places.PLACES).map(([path, answer]): [string, Place] => [
    path,
    (given, request) => start(servicesOf(given), answer(request), errorOf),
  ]),
);

/** Bring a database up to date. Safe to call on every start and from several servers at once. */
export const migrate = (db: Sql, migrations?: string[][]): Promise<void> =>
  start(databaseOf({ db }), bringUpToDate(migrations));

/** Something the person starting the server must fix. The message says which variable to set. */
export class ConfigError extends Error {
  override name = "ConfigError";
}
export function readConfig(env: Env, options: { production: boolean }): Config {
  const read = configOf(env, options);
  if (Result.isFailure(read)) throw new ConfigError(read.failure.message);
  return read.success;
}

/** For drivers and tests: every row of one statement. */
export const all = <Row>(db: Sql, statement: Statement): Promise<Row[]> =>
  start(databaseOf({ db }), database.all<Row>(statement));
export const hashToken = (token: string): Promise<string> =>
  Effect.runPromise(tokens.hashToken(token));
