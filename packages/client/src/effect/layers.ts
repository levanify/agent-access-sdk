/** `People` for a program that runs. Closing one sends what agents did, for five seconds at most. */
import { Effect, Layer } from "effect";
import { SCOPES, type Scope } from "../api.ts";
import type { People as PeopleOfPromises } from "../types.ts";
import { Access, type Connection, type Keeping } from "./access.ts";
import { Respond, type WrongSettings } from "./errors.ts";
import { attempt } from "./given.ts";
import { type HostApp, hostApp } from "./host-app.ts";
import { type JustMe, justMe } from "./just-me.ts";
import { agentAccess, People, type PeopleShape, type Project } from "./people.ts";
import { makeRecorder } from "./recorder.ts";
import { chosen } from "./settings.ts";

/** People, organizations and agents as Agent Access knows them. With `Access`, for a gateway. */
export const layerAccess = (options: Project & Connection & Keeping) =>
  Layer.effect(
    People,
    Effect.gen(function* () {
      const access = yield* Access;
      const recorder = yield* makeRecorder({
        waitUntil: options.waitUntil,
        send: (actions) => access.call("record", { actions }),
      });
      yield* Effect.addFinalizer(() => recorder.close);
      return People.of(agentAccess(access, recorder, options));
    }),
  ).pipe(Layer.provideMerge(Access.layer(options)));

/** One person, who holds the owner key. */
export const layerJustMe = (options: JustMe) => Layer.effect(People, justMe(options));

/** The app that this project is part of, which has people of its own. */
export const layerHostApp = (options: HostApp) => Layer.effect(People, hostApp(options));

/**
 * From the settings of the server:
 *
 * - `AGENT_ACCESS_URL`, `AGENT_ACCESS_ID` and `AGENT_ACCESS_SECRET`: Agent Access.
 * - `HOST_APP_SECRET` and `HOST_APP_URL`: the app that this project is part of.
 * - `OWNER_KEY`: one person.
 *
 * Exactly one of them, because two would leave open who decides.
 */
export const layer = (options: Project & Keeping & { readonly project: string }) =>
  Layer.unwrap(
    Effect.map(chosen, (choice): Layer.Layer<People, WrongSettings> => {
      if (choice.kind === "access") return layerAccess({ ...options, ...choice });
      return choice.kind === "host"
        ? layerHostApp({ ...options, ...choice })
        : layerJustMe({ ...options, ...choice });
    }),
  );

/**
 * For a program that is given the `People` of `@agent-access/client`, which keep their promises. They are
 * asked at the moment of each call, and stay whoever made them's to close.
 */
export const layerFrom = (
  given: PeopleOfPromises,
  /** What a person may do here. Everything that Agent Access knows when it is not said. */
  scopes: readonly Scope[] = SCOPES,
) => Layer.succeed(People, fromPromises(given, scopes));

const fromPromises = (given: PeopleOfPromises, scopes: readonly Scope[]): PeopleShape => {
  const rules = (organization: string) => attempt(() => given.rules(organization));
  const { credits, passes } = given;
  return {
    ...{ kind: given.kind, scopes, rules },
    // It draws its own pages for what is expected to go wrong.
    handle: (request) => Effect.promise(() => given.handle(request)),
    who: (request) => attempt(() => given.who(request)),
    ask: (request) => given.ask(request),
    agent: Effect.fnUntraced(function* (request) {
      const found = yield* attempt(() => given.agent(request));
      return found instanceof Response ? yield* new Respond({ response: found }) : found;
    }),
    identity: (person) => attempt(() => given.identity(person)),
    roleOf: (item, identity) => attempt(() => given.roleOf(item, identity)),
    call: (operation, input) => attempt(() => given.call(operation, input)),
    connecting: (by) => attempt(() => given.connecting(by)),
    record: (agent, done) => Effect.sync(() => given.record(agent, done)),
    recorded: Effect.promise(() => given.recorded()),
    credits: credits && {
      reserve: (input) => attempt(() => credits.reserve(input)),
      settle: (input) => attempt(() => credits.settle(input)),
    },
    passes: passes && {
      reachable: (person) => attempt(() => passes.reachable(person)),
      get: (person, resource) => attempt(() => passes.get(person, resource)),
      page: (resource, returnTo) => passes.page(resource, returnTo),
    },
  };
};
