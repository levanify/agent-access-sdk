/** The three better-auth servers, as the rest of the code asks them. */
import { type AccessFailure, AccessRefused, AccessUnreachable } from "@agent-access/client/effect";
import { Context, Effect } from "effect";
import { personOfSession } from "../directory/people.ts";
import type { Account } from "../directory/types.ts";
import { SignInFailed, SignInRefused } from "../errors.ts";
import type { AgentServer, ProjectServer, ProviderServer } from "./better.ts";

type Started<Server> = Effect.Effect<Server, SignInFailed>;

/** Each is started when somebody first needs it. */
export class Servers extends Context.Service<
  Servers,
  {
    /** Sessions, and what agents get. */
    readonly agents: Started<AgentServer>;
    /** Signing in to projects. */
    readonly people: Started<ProjectServer>;
    /** Signing in with a provider. */
    readonly outside: Started<ProviderServer>;
    /** What cookies and links are signed with. */
    readonly secret: Effect.Effect<string>;
  }
>()("agent-access/Servers") {}

/** What our own code said to better-auth comes back as it was. */
const why = (cause: unknown): AccessFailure | SignInFailed | SignInRefused => {
  if (cause instanceof AccessRefused || cause instanceof AccessUnreachable) return cause;
  const status =
    typeof cause === "object" && cause && "statusCode" in cause ? cause.statusCode : undefined;
  // Its own, for example when the consent page was open too long.
  return typeof status === "number" && status < 500
    ? new SignInRefused({ status })
    : new SignInFailed({ cause });
};
export const asked = <A>(ask: () => Promise<A>) => Effect.tryPromise({ try: ask, catch: why });

export const currentPerson = Effect.fn("auth.currentPerson")(function* ({ headers }: Request) {
  if (!headers.has("cookie")) return null;
  const server = yield* (yield* Servers).agents;
  const found = yield* asked(() => server.api.getSession({ headers }));
  return found && ((yield* personOfSession(found.session.id)) satisfies Account | null);
});
