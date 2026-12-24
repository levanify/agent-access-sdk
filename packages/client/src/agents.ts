/** The door for agents: a project's MCP address, with Agent Access giving out the tokens. */
import type { Access } from "./access.ts";
import { AccessError, type AgentIdentity, type Scope } from "./contracts.ts";

export interface Agents {
  /** Answers `/.well-known/oauth-protected-resource…`, where agents learn how to sign in. */
  metadata(request: Request): Response | null;
  /** Who sent this request, or the answer that makes an agent sign in. */
  who(request: Request): Promise<AgentIdentity | Response>;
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
        authorization_servers: [access.settings.url],
        scopes_supported: scopes,
        bearer_methods_supported: ["header"],
      };
      // Agents that run in a browser read it from their own page.
      return Response.json(body, { headers: { "access-control-allow-origin": "*" } });
    },
    async who(request) {
      const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
      if (token)
        try {
          return await access.call("agent", { token });
        } catch (error) {
          // Not valid any more: signing in again helps. Anything else is not the agent's fault.
          const expected = error instanceof AccessError && /^(not_found|invalid)$/.test(error.code);
          if (!expected) throw error;
        }
      const rest = below(request, root) ?? "";
      const challenge = [
        ...(token ? ['error="invalid_token"'] : []),
        `resource_metadata="${origin}${document}${rest === "/" ? "" : rest}"`,
        `scope="${scopes.join(" ")}"`,
      ];
      return Response.json(
        { error: token ? "invalid_token" : "unauthorized" },
        { status: 401, headers: { "www-authenticate": `Bearer ${challenge.join(", ")}` } },
      );
    },
  };
}
