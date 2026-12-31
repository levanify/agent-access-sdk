/** Which part of the server answers a request. */
import { Console, Effect } from "effect";
import { api } from "./api.ts";
import type { Auth } from "./auth/index.ts";
import { messagePage } from "./auth/pages.tsx";
import { Settings } from "./host.ts";
import { htmlPage } from "./http/page.tsx";
import { PLACES } from "./places.ts";
import { portal } from "./portal/index.tsx";
import type { Shown } from "./portal/shown.ts";

const drawn = (answer: Response | Shown) =>
  answer instanceof Response ? Effect.succeed(answer) : htmlPage(answer);

/** Addresses are compared exactly: every other spelling of one is an address that we do not have. */
export const route = Effect.fn("access.route")(function* (request: Request, auth: Auth) {
  const { pathname } = new URL(request.url);
  const place = Object.hasOwn(PLACES, pathname) && PLACES[pathname];
  if (place) return yield* place(request);
  if (pathname.startsWith("/v1/")) return yield* api(request);
  return yield* drawn((yield* auth.handle(request)) ?? (yield* portal(request)));
});

/** The error may quote what somebody sent, so only the server's own log gets it. */
export const broken = Effect.fnUntraced(function* (error: unknown) {
  yield* Console.error("Request failed:", error);
  return yield* htmlPage(messagePage(500, "Something broke", "This is our fault. Try again soon."));
});

/** Browsers then never ask for this server without encryption. */
export const secured = Effect.fnUntraced(function* (response: Response) {
  if (!(yield* Settings).appOrigin.startsWith("https:")) return response;
  const headers = new Headers(response.headers);
  headers.set("Strict-Transport-Security", "max-age=31536000");
  return new Response(response.body, { status: response.status, headers });
});
