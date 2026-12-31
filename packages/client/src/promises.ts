/**
 * The one place where promises run what is written with Effect, and where the promises of a project come
 * in. Every function that a project calls without Effect is here.
 */
import { Clock, Context, Effect, Redacted, Result, Scheduler } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  type ActionRecord,
  type Api,
  ERROR_CODES,
  type ErrorCode,
  type Identity,
  type Scope,
} from "./api.ts";
import { type Access as Connected, type Connection, connect, roleIn } from "./effect/access.ts";
import { createAgents as doorFor } from "./effect/agents.ts";
import type { AccessFailure, Respond, WrongSettings } from "./effect/errors.ts";
import { unreachable } from "./effect/errors.ts";
import { attempt, isAccessError } from "./effect/given.ts";
import { hostApp as peopleOfApp, signHostPerson as signed } from "./effect/host-app.ts";
import { justMe as onePerson } from "./effect/just-me.ts";
import {
  agentAccess as accessPeople,
  type DirectoryOperation,
  type PeopleShape,
} from "./effect/people.ts";
import { makeRecorder, type Recorder as Sending } from "./effect/recorder.ts";
import { accessChoice, choose } from "./effect/settings.ts";
import { answerSharing as answer, type Check as Ours } from "./effect/sharing.ts";
import type {
  Access,
  AccessSettings,
  Agents,
  Check,
  Directory,
  HostPerson,
  People,
  ProjectOptions,
  Reaching,
  Recorder,
  SharedItem,
} from "./types.ts";

/** An expected failure. `message` says what is wrong and what to do next. */
export class AccessError extends Error {
  override name = "AccessError";
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
  get status() {
    return ERROR_CODES[this.code];
  }
}

type Failure = AccessFailure | WrongSettings;

/** With the clock and the `fetch` that somebody gave, if they did. */
export function edge(
  given: { now?: (() => number) | undefined; fetch?: typeof fetch | undefined } = {},
) {
  /** As a request always went out: to an address in full, with plain headers. */
  const fetching: typeof fetch = (input, init) =>
    Promise.resolve(
      (given.fetch ?? fetch)(String(input), {
        ...init,
        headers: Object.fromEntries(new Headers(init?.headers)),
      }),
    );
  const base = Context.make(FetchHttpClient.Fetch, fetching);
  const context = given.now ? Context.add(base, Clock.Clock, clockOf(given.now)) : base;
  const run = Effect.runPromiseWith(context);
  return {
    /** Fails with an `AccessError`. What nobody expected comes as it was. */
    run: <A>(effect: Effect.Effect<A, Failure>, signal?: AbortSignal | null): Promise<A> =>
      run(Effect.mapError(signal ? until(signal, effect) : effect, errorOf), { scheduler }),
    /** For what has nothing to wait for. */
    now: <A>(effect: Effect.Effect<A, Failure>): A =>
      Effect.runSyncWith(context)(Effect.mapError(effect, errorOf)),
  };
}
export type Edge = ReturnType<typeof edge>;

/** Goes on in microtasks as promises do, also where a test has stopped the timers. */
const scheduler = new Scheduler.MixedScheduler("sync");

const clockOf = (now: () => number): Clock.Clock => {
  const real = Effect.runSync(Clock.Clock);
  return {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => BigInt(Math.round(now())) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(Math.round(now())) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: real.monotonicTimeNanos,
    // Only the time of day is somebody else's.
    sleep: (duration) => real.sleep(duration),
  };
};

/** Ends with the signal, as a request does. */
const until = <A, E>(signal: AbortSignal, effect: Effect.Effect<A, E>) =>
  Effect.raceFirst(
    effect,
    Effect.callback<never, AccessFailure>((resume) => {
      const end = () => resume(Effect.fail(unreachable(signal.reason)));
      if (signal.aborted) return end();
      signal.addEventListener("abort", end, { once: true });
      return Effect.sync(() => signal.removeEventListener("abort", end));
    }),
  );
/** What a project gets to see. */
export function errorOf(failure: Failure): Error {
  if (failure._tag === "WrongSettings") return new Error(failure.message);
  const { cause } = failure;
  // It came from a project, and goes back as it was.
  if (isAccessError(cause)) return cause;
  const error = new AccessError(failure.code, failure.message);
  return cause === undefined ? error : Object.assign(error, { cause });
}

/** The answer of a door, where a refusal can be an answer too. */
export const orAnswer = <A>(
  effect: Effect.Effect<A, AccessFailure | Respond>,
): Effect.Effect<A | Response, AccessFailure> =>
  Effect.catchTag(effect, "Respond", ({ response }) => Effect.succeed(response));

const inText = ({ url, id, secret }: Connection): AccessSettings => ({
  ...{ url, id, secret: Redacted.value(secret) },
});

/**
 * Null when nothing is set: the project then runs without Agent Access. Half of the settings is a
 * mistake, and running on would leave the project open.
 */
export function readAccessSettings(env: Record<string, string | undefined>): AccessSettings | null {
  const chosen = Result.getOrThrowWith(accessChoice(env), errorOf);
  return chosen && inText(chosen);
}

interface Options extends Reaching {
  now?: (() => number) | undefined;
}

const connected = (
  settings: AccessSettings,
  { waitUntil }: Pick<Reaching, "waitUntil">,
  { now }: Edge,
): Connected["Service"] =>
  now(
    connect({ ...settings, secret: Redacted.make(settings.secret), waitUntil }).pipe(
      Effect.provide(FetchHttpClient.layer),
    ),
  );

export function connectAccess(settings: AccessSettings, options: Options = {}): Access {
  const by = edge(options);
  const { run } = by;
  const access = connected(settings, options, by);
  return {
    settings: { ...settings, url: access.connection.url },
    identity: (person, asked) => run(access.identity(person, asked)),
    rules: (organization) => run(access.rules(organization)),
    roleOf: (item, identity) => run(roleIn(access.rules, item, identity)),
    pass: (person, resource) => run(access.pass(person, resource)),
    call: (operation, input, { signal } = {}) => run(access.call(operation, input), signal),
    fetch: (path, init) => run(access.send(path, init), init.signal),
  };
}

const recording = (recorder: Sending, { now, run }: Edge): Recorder => ({
  record: (agent, done) => now(recorder.record(agent, done)),
  recorded: () => run(recorder.recorded),
});

export function createRecorder(
  access: Pick<Access, "call">,
  { waitUntil }: Pick<Reaching, "waitUntil"> = {},
  /** Ends early when the signal says so. */
  pause?: (ms: number, signal: AbortSignal) => Promise<void>,
): Recorder {
  const by = edge();
  const recorder = by.now(
    makeRecorder({
      waitUntil,
      send: (actions) => attempt((signal) => access.call("record", { actions }, { signal })),
      ...(pause && {
        pause: (ms) => Effect.promise((signal) => Promise.resolve(pause(ms, signal))),
      }),
    }),
  );
  return recording(recorder, by);
}

export function createAgents(options: {
  access: Access;
  /**
   * The full MCP address, exactly as it was registered. Addresses below it work too, such as one for
   * each workspace: a token is good for all of them, and the project decides what each one shows.
   */
  resource: string;
  scopes: readonly Scope[];
}): Agents {
  const { access, resource, scopes } = options;
  const { run } = edge();
  const door = doorFor({
    ...{ issuer: access.settings.url, resource, scopes },
    agent: (token) => attempt(() => access.call("agent", { token })),
  });
  return { metadata: door.metadata, who: (request) => run(orAnswer(door.who(request))) };
}

/** People, organizations and agents as Agent Access knows them. */
export function agentAccess(
  options: ProjectOptions & Reaching & { settings: AccessSettings },
): People {
  const by = edge(options);
  const { waitUntil } = options;
  const access = connected(options.settings, options, by);
  // What is told about an agent has the time of this computer, whatever `now` says.
  const real = edge(options.fetch ? { fetch: options.fetch } : {});
  const send = (actions: ActionRecord[]) => access.call("record", { actions });
  const recorder = real.now(makeRecorder({ waitUntil, send }));
  return { ...promised(accessPeople(access, recorder, options), by), ...recording(recorder, real) };
}

/** What is written with Effect, as promises. */
export function promised(people: PeopleShape, by: Edge): People {
  const { run } = by;
  const { credits, passes } = people;
  return {
    ...recording(people, by),
    kind: people.kind,
    handle: (request) => run(people.handle(request)),
    who: (request) => run(people.who(request)),
    ask: people.ask,
    agent: (request) => run(orAnswer(people.agent(request))),
    identity: (person) => run(people.identity(person)),
    rules: (organization) => run(people.rules(organization)),
    roleOf: (item, identity) => run(people.roleOf(item, identity)),
    call: (operation, input) => run(people.call(operation, input)),
    connecting: (identity) => run(people.connecting(identity)),
    credits: credits && {
      reserve: (input) => run(credits.reserve(input)),
      settle: (input) => run(credits.settle(input)),
    },
    passes: passes && {
      reachable: (person) => run(passes.reachable(person)),
      get: (person, resource) => run(passes.get(person, resource)),
      page: passes.page,
    },
  };
}

/** The directory of a project, whichever kind it is. */
const directoryOf = (directory: Pick<Directory, "call">) => ({
  call: <Name extends DirectoryOperation>(operation: Name, input: Api[Name]["input"]) =>
    attempt(() => directory.call(operation, input)),
});

/** One person, who holds the owner key. For running a project alone, without Agent Access. */
export function justMe(
  options: ProjectOptions & {
    /** Whoever has it is the owner. A new one signs out every browser and every agent. */
    ownerKey: string;
    /** Part of the cookie's name, so that two projects on one computer do not share it. */
    project: string;
    /** What stands next to what this person writes. */
    name?: string;
  },
): People {
  const by = edge({ now: options.now });
  return promised(by.now(onePerson({ ...options, ownerKey: Redacted.make(options.ownerKey) })), by);
}

/** Signs what a host app says. For its server only, because whoever has the secret can be anybody. */
export function signHostPerson(
  secret: string,
  /** Address of the project that the message is for. */
  origin: string,
  person: HostPerson,
  { seconds = 300, now }: { seconds?: number; now?: () => number } = {},
): Promise<string> {
  return edge({ now }).run(signed(Redacted.make(secret), origin, person, seconds));
}

/**
 * The app that a project is part of, which has people of its own. Its server signs a short message
 * that says who somebody is (a JSON Web Token, HS256), and this trusts it.
 */
export function hostApp(
  options: ProjectOptions & {
    /** Shared with the app's server. */
    secret: string;
    /** Part of the cookie's name, so that two projects on one computer do not share it. */
    project: string;
    /** The app's page that sends people to `{path}/enter?token=…&return=…`, or posts the two there. */
    signInUrl: string;
    /** Whether an item can be opened to people who are not signed in. */
    sharePublicly?: boolean;
    /** Lets people share with others whom the app knows. Without it they are not found. */
    directory?: Pick<Directory, "call"> & Pick<People, "identity">;
  },
): People {
  const by = edge({ now: options.now });
  const { directory: given } = options;
  const directory = given && {
    ...directoryOf(given),
    identity: (person: string) => attempt(() => given.identity(person)),
  };
  return promised(
    by.now(peopleOfApp({ ...options, secret: Redacted.make(options.secret), directory })),
    by,
  );
}

/**
 * From the settings of the server:
 *
 * - `AGENT_ACCESS_URL`, `AGENT_ACCESS_ID` and `AGENT_ACCESS_SECRET`: Agent Access.
 * - `HOST_APP_SECRET` and `HOST_APP_URL`: the app that this project is part of.
 * - `OWNER_KEY`: one person.
 *
 * Exactly one of them, because two would leave open who decides.
 */
export function readPeople(
  env: Record<string, string | undefined>,
  options: ProjectOptions & Reaching & { project: string },
): People {
  const choice = Result.getOrThrowWith(choose(env), errorOf);
  switch (choice.kind) {
    case "access":
      return agentAccess({ ...options, settings: inText(choice) });
    case "host":
      return hostApp({
        ...options,
        secret: Redacted.value(choice.secret),
        signInUrl: choice.signInUrl,
      });
    case "me":
      return justMe({ ...options, ownerKey: Redacted.value(choice.ownerKey) });
  }
}

/** Answers one request about who can open an item. `by` has to be allowed to open it already. */
export function answerSharing(
  directory: Directory,
  request: Request,
  by: Identity,
  item: SharedItem,
): Promise<Response> {
  /** In the project's transaction, a refusal has to be thrown. */
  const asked =
    (check: Ours): Check =>
    (shares) =>
      Result.getOrThrowWith(check(shares), errorOf);
  const theirs = {
    ...directoryOf(directory),
    rules: (organization: string) => attempt(() => directory.rules(organization)),
  };
  return edge().run(
    answer(theirs, request, by, {
      // One by one, because an item can be an object of a class.
      ...{ name: item.name, url: item.url, organization: item.organization, roles: item.roles },
      ...{ warning: item.warning, publicly: item.publicly },
      list: attempt(() => item.list()),
      put: (share, check) => attempt(() => item.put(share, asked(check))),
      remove: (principal, check) => attempt(() => item.remove(principal, asked(check))),
    }),
  );
}
