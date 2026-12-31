/** What somebody sent with a form on one of our pages. */
import { Effect } from "effect";
import { refused } from "../errors.ts";
import { Settings } from "../host.ts";
import { readText } from "./body.ts";

/** Forms carry the session cookie wherever they were sent from, so they must come from our own pages. */
const requireSameOrigin = Effect.fnUntraced(function* ({ headers }: Request) {
  const site = headers.get("sec-fetch-site");
  const { appOrigin } = yield* Settings;
  if (headers.get("origin") !== appOrigin || (site !== null && site !== "same-origin"))
    return yield* refused("forbidden", "This request must come from a page on this site.");
});

/** Every form on our pages is read through this, so none can skip the same-origin check. */
export const readForm = Effect.fn("body.readForm")(function* (request: Request) {
  yield* requireSameOrigin(request);
  return new URLSearchParams(yield* readText(request));
});
