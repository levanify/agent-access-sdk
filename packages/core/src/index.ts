/** The server: give it what your cloud supplies, and send it every request. */
import { api } from "./api.ts";
import { createAuth } from "./auth/index.ts";
import { messagePage } from "./auth/pages.tsx";
import { first, sql } from "./db/sql.ts";
import { json } from "./http/respond.ts";
import { stripeMessage } from "./payments.ts";
import { portal } from "./portal/index.tsx";
import type { Config, Context, Ports } from "./ports.ts";
import { ask } from "./promises.ts";

export { AccessError } from "@agent-access/client";
export { ConfigError, type Env, isLocalHost, readConfig } from "./config.ts";
export { migrate } from "./db/schema.ts";
export { GuardFailed } from "./db/sql.ts";
export * from "./ports.ts";

/** For programs that are neither projects nor agents. */
type Place = (ctx: Context, request: Request) => Promise<Response>;
export const PLACES: Record<string, Place> = {
  "/healthz": async () => json({ ok: true }),
  // For whatever sends people here: not while the database is away. Restarting us would not help it.
  async "/readyz"({ ports }) {
    const ready = await first(ports.db, sql`SELECT COUNT(*) AS n FROM migrations`).catch(
      () => null,
    );
    return json({ ok: ready !== null }, ready ? 200 : 503);
  },
  "/payments/stripe": (ctx, request) => ask(ctx, stripeMessage(request)),
};

export function createAccess(
  ports: Ports,
  config: Config,
): (request: Request) => Promise<Response> {
  const ctx: Context = { ports, config };
  const auth = createAuth(ctx);

  async function route(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (Object.hasOwn(PLACES, pathname)) return (PLACES[pathname] as Place)(ctx, request);
    if (pathname.startsWith("/v1/")) return ask(ctx, api(request));
    return (await auth.handle(request)) ?? (await portal(ctx, auth, request));
  }

  return async (request) => {
    let response: Response;
    try {
      response = await route(request);
    } catch (error) {
      // The message may quote what somebody sent, so only the server's own log gets it.
      console.error("Request failed:", error);
      response = await messagePage(500, "Something broke", "This is our fault. Try again soon.");
    }
    if (!config.appOrigin.startsWith("https:")) return response;
    const headers = new Headers(response.headers);
    headers.set("Strict-Transport-Security", "max-age=31536000");
    return new Response(response.body, { status: response.status, headers });
  };
}
