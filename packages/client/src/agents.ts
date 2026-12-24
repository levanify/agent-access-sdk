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
  /** The full MCP address, exactly as it was registered. */
  resource: string;
  scopes: readonly Scope[];
}): Agents {
  const { access, resource, scopes } = options;
  const { origin, pathname } = new URL(resource);
  const document = `/.well-known/oauth-protected-resource${pathname === "/" ? "" : pathname}`;
  return {
    metadata(request) {
      if (new URL(request.url).pathname !== document) return null;
      const body = {
        resource,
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
      const challenge = [
        ...(token ? ['error="invalid_token"'] : []),
        `resource_metadata="${origin}${document}"`,
        `scope="${scopes.join(" ")}"`,
      ];
      return Response.json(
        { error: token ? "invalid_token" : "unauthorized" },
        { status: 401, headers: { "www-authenticate": `Bearer ${challenge.join(", ")}` } },
      );
    },
  };
}
