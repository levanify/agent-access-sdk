/** Whoever called: a person at a page, or an agent that works for one. */
import { Context, Effect } from "effect";
import type { AgentIdentity, Identity, Person, Principal, Scope } from "../api.ts";
import { traceOf } from "../roles.ts";
import type { Done } from "../types.ts";
import { NotSignedIn, refused } from "./errors.ts";
import { People } from "./people.ts";

export interface CallerShape {
  readonly identity: Identity;
  readonly person: Person;
  /** Every principal that lets them in, except `everyone`. */
  readonly principals: readonly Principal[];
  /** Whom the work belongs to, and who pays for it. Null for what is one person's own. */
  readonly organization: string | null;
  /** A person may do everything that the project knows. */
  readonly scopes: readonly Scope[];
  /** Null for a person. */
  readonly agent: AgentIdentity["agent"] | null;
}

/** Read it with `yield* Caller`. Only what enters through a door has one. */
export class Caller extends Context.Service<Caller, CallerShape>()("@agent-access/client/Caller") {}

/** What the doors of `@agent-kit/product` take from whoever let somebody in. */
export interface Entered {
  readonly scopes: readonly Scope[];
  readonly services: Context.Context<Caller>;
  /** Says what the agent did. Left out for people at a page. */
  readonly record?: (done: Done) => Effect.Effect<void>;
}

export const callerOf = (
  identity: Identity | AgentIdentity,
  entered: { readonly organization: string | null; readonly scopes: readonly Scope[] },
): CallerShape => ({
  ...{ identity, person: identity.person, principals: identity.principals, ...entered },
  agent: "agent" in identity ? identity.agent : null,
});

/** For the doors of agents. Fails with `Respond`, which has the answer that makes them sign in. */
export const enterAgent = Effect.fn("People.enterAgent")(function* (request: Request) {
  const people = yield* People;
  const identity = yield* people.agent(request);
  const { scopes, organization } = identity;
  return {
    scopes,
    services: Context.make(Caller, callerOf(identity, { scopes, organization })),
    record: (done: Done) => people.record(identity, { trace: traceOf(request), ...done }),
  } satisfies Entered;
});

/** For the doors of people at a page, who work in this organization or in none. */
export const enterPerson = Effect.fn("People.enterPerson")(function* (
  request: Request,
  organization: string | null = null,
) {
  const people = yield* People;
  const identity = yield* people.who(request);
  if (!identity) return yield* new NotSignedIn({ message: "Sign in first." });
  if (organization !== null && !identity.organizations.some(({ id }) => id === organization))
    return yield* refused("forbidden", "You are not in this organization. Choose another one.");
  const { scopes } = people;
  return {
    scopes,
    services: Context.make(Caller, callerOf(identity, { scopes, organization })),
  } satisfies Entered;
});
