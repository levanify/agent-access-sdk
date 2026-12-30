import type { Scope } from "@agent-access/client";

/** What Agent Access has to know about each product of Agent Kit. */
export interface ProductDefaults {
  name: string;
  /** Where it runs on your own computer when nothing else is set. */
  url: string;
  /** Below its address, where agents reach it. */
  path: string;
  scopes: readonly Scope[];
}
const product = (
  name: string,
  url: string,
  scopes: readonly Scope[] = ["read", "write"],
  path = "/mcp",
): ProductDefaults => ({ name, url, scopes, path });

/** Register the public resource separately. It is never one of its own targets. */
export const KIT_GATEWAY = product("Agent Kit", "http://localhost:4600");
export const PRODUCTS = {
  kanban: product("Kanban", "http://localhost:4610"),
  crm: product("CRM", "http://localhost:4620", ["read", "write"], "/kit/mcp"),
  video: product("Video", "http://localhost:4800"),
  tables: product("Tables", "http://localhost:4500"),
  office: product("Office", "http://localhost:4100"),
  whiteboard: product("Whiteboard", "http://localhost:4400"),
  // Without `publish`, no agent can put a site online.
  sites: product("Sites", "http://localhost:8787", ["read", "write", "publish"]),
  brain: product("Brain", "http://127.0.0.1:4747"),
  memory: product("Memory", "http://127.0.0.1:7490"),
  // The example chat, which passes these addresses on. It speaks HTTP to agents and not MCP.
  harness: product("Harness", "http://localhost:4710", ["read", "write"], "/v1"),
} satisfies Record<string, ProductDefaults>;
export type ProductId = keyof typeof PRODUCTS;
