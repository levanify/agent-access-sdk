/** How a page of the portal is put together: what it loads, how it is drawn, and what its buttons do. */
import type { AccessFailure } from "@agent-access/client/effect";
import type { Effect } from "effect";
import type { DatabaseFailed } from "../errors.ts";
import type { Host } from "../host.ts";
import { redirect } from "../http/respond.ts";
import type { Shown, Visit } from "./shown.ts";
import type { Done } from "./views/shared.tsx";

type Failure = AccessFailure | DatabaseFailed;

export interface PortalPage {
  view: (visit: Visit) => Effect.Effect<Shown, Failure, Host>;
  /**
   * By what the button sends as `do`. Answers with a redirect, or directly when it shows a link or key
   * this once.
   */
  actions?: Record<
    string,
    (visit: Visit, form: URLSearchParams) => Effect.Effect<Shown | Response, Failure, Host>
  >;
}

/** The address carries only the key of the message, so nobody can put words here. */
export const done = (visit: Visit, message: Done, path = visit.url.pathname) =>
  redirect(`${visit.appOrigin}${path}?done=${message}`);
