/** Small pieces every route shares. */
import { AccessError } from "@agent-access/client";

/** Forms carry the session cookie wherever they were sent from, so they must come from our own pages. */
export function requireSameOrigin(request: Request, origin: string): void {
  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== origin || (site !== null && site !== "same-origin"))
    throw new AccessError("forbidden", "This request must come from a page on this site.");
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}
