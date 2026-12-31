/** Answers that every route shares, and where they may lead. */

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

/**
 * Where to go after signing in. Always an absolute URL on our own origin: a path such as `/.//evil`
 * is harmless as part of one, but would leave the origin if sent as a relative `Location`.
 */
export function returnUrl(path: string | null | undefined, appOrigin: string): string {
  if (path?.startsWith("/") && URL.canParse(path, appOrigin)) {
    const url = new URL(path, appOrigin);
    if (url.origin === appOrigin) return url.href;
  }
  return `${appOrigin}/`;
}

export function redirect(location: string, headers: HeadersInit = {}): Response {
  const response = new Response(null, { status: 303, headers });
  response.headers.set("Location", location);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
