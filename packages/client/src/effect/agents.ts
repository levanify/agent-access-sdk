/** The door for agents: a project's MCP address, with Agent Access giving out the tokens. */
import { Effect } from "effect";
import type { AgentIdentity, Scope } from "../api.ts";
import { bearerOf } from "./browser.ts";
import { type AccessFailure, Respond } from "./errors.ts";

export interface Agents {
  /** Answers `/.well-known/oauth-protected-resource…`, where agents learn how to sign in. */
  readonly metadata: (request: Request) => Response | null;
  /** Who sent this request, or the answer that makes an agent sign in. */
  readonly who: (request: Request) => Effect.Effect<AgentIdentity, AccessFailure | Respond>;
}

/** Makes an agent sign in. */
export const signInFirst = (token: string | undefined, challenge = "Bearer") =>
  new Respond({
    response: Response.json(
      { error: token ? "invalid_token" : "unauthorized" },
      { status: 401, headers: { "www-authenticate": challenge } },
    ),
  });

export function createAgents(options: {
  /** Whom the token speaks for, from Agent Access. */
  readonly agent: (token: string) => Effect.Effect<AgentIdentity, AccessFailure>;
  /** The address of Agent Access. */
  readonly issuer: string;
  /**
   * The full MCP address, exactly as it was registered. Addresses below it work too, such as one for
   * each workspace: a token is good for all of them, and the project decides what each one shows.
   */
  readonly resource: string;
  readonly scopes: readonly Scope[];
}): Agents {
  const { agent, issuer, resource, scopes } = options;
  const { origin, pathname } = new URL(resource);
  const document = `/.well-known/oauth-protected-resource${pathname === "/" ? "" : pathname}`;
  /** What stands after `base` in the path of a request, or null when it is somewhere else. */
  const below = (request: Request, base: string) => {
    const { pathname: path } = new URL(request.url);
    const rest = path.startsWith(base) ? path.slice(base.length) : null;
    return rest === "" || rest?.startsWith("/") ? rest : null;
  };
  const root = pathname.replace(/\/$/, "");
  return {
    metadata(request) {
      const rest = below(request, document);
      if (rest === null) return null;
      const body = {
        // Clients may insist that this is the very address they were given.
        resource: rest ? `${origin}${root}${rest}` : resource,
        authorization_servers: [issuer],
        scopes_supported: scopes,
        bearer_methods_supported: ["header"],
      };
      // Agents that run in a browser read it from their own page.
      return Response.json(body, { headers: { "access-control-allow-origin": "*" } });
    },
    who: Effect.fn("People.agent")(function* (request) {
      const token = bearerOf(request);
      if (token) {
        const found = yield* agent(token).pipe(
          Effect.catchTag("AccessRefused", (error) =>
            // Not valid any more: signing in again helps. Anything else is not the agent's fault.
            error.code === "not_found" || error.code === "invalid"
              ? Effect.succeed(null)
              : Effect.fail(error),
          ),
        );
        if (found) return found;
      }
      const rest = below(request, root) ?? "";
      const challenge = [
        ...(token ? ['error="invalid_token"'] : []),
        `resource_metadata="${origin}${document}${rest === "/" ? "" : rest}"`,
        `scope="${scopes.join(" ")}"`,
      ];
      return yield* signInFirst(token, `Bearer ${challenge.join(", ")}`);
    }),
  };
}
