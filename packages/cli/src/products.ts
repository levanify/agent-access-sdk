/** The products of Agent Kit, and what somebody does not have to type for them. */
import type { ProjectKind, Scope } from "@agent-access/client";

/** What Agent Access has to know about each product of Agent Kit. */
export interface ProductDefaults {
  name: string;
  /** Where it runs on your own computer when nothing else is set. */
  url: string;
  /** Below its address, where agents reach it. */
  path: string;
  scopes: readonly Scope[];
  kind: ProjectKind;
}
const product = (
  name: string,
  url: string,
  {
    scopes = ["read", "write"],
    path = "/mcp",
    kind = "work",
  }: Partial<Omit<ProductDefaults, "name" | "url">> = {},
): ProductDefaults => ({ name, url, scopes, path, kind });

/** The address through which agents reach the others. `agent-access connect kit` */
export const KIT_GATEWAY = product("Agent Kit", "http://localhost:4600", {
  scopes: ["read", "write", "publish"],
  kind: "gateway",
});
/**
 * Only what saves typing. A product that is not here works just as well: connect it with `--name` and
 * `--url`. The key is also its handle in Kit.
 */
export const PRODUCTS = {
  kanban: product("Kanban", "http://localhost:4610"),
  crm: product("CRM", "http://localhost:4620"),
  video: product("Video", "http://localhost:4800"),
  tables: product("Tables", "http://localhost:4500"),
  office: product("Office", "http://localhost:4100"),
  whiteboard: product("Whiteboard", "http://localhost:4400"),
  // Without `publish`, no agent can put a site online.
  sites: product("Sites", "http://localhost:8787", { scopes: ["read", "write", "publish"] }),
  brain: product("Brain", "http://127.0.0.1:4747"),
  memory: product("Memory", "http://127.0.0.1:7490", { kind: "personal" }),
  // The example chat, which passes these addresses on. It speaks HTTP to agents and not MCP.
  harness: product("Harness", "http://localhost:4710", { path: "/v1" }),
} satisfies Record<string, ProductDefaults>;
export type ProductId = keyof typeof PRODUCTS;

/** By what somebody typed. */
export const productOf = (text: string): ProductDefaults | undefined => {
  const name = text.toLowerCase();
  if (name === "kit") return KIT_GATEWAY;
  return Object.entries(PRODUCTS).find(([key]) => key === name)?.[1];
};
