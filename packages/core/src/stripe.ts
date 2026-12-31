/** What goes to Stripe, and how to know that something comes from there. */
import { Console, Effect, Result, Schema } from "effect";
import { noAnswer } from "./errors.ts";
import { withCrypto } from "./tokens.ts";

const STRIPE = "https://api.stripe.com/v1/checkout/sessions";

class StripeAway extends Schema.TaggedError<StripeAway, { readonly brand: unique symbol }>()(
  "StripeAway",
  {},
) {}
const away = () => new StripeAway();
/** Null when nothing came. Why does not matter, and could quote what was asked. */
const orNull = <A>(answer: Effect.Effect<A, StripeAway>) =>
  Effect.catchTag(answer, "StripeAway", () => Effect.succeed(null));

const Session = Schema.Struct({
  url: Schema.String.check(
    Schema.makeFilter((url) => URL.canParse(url) && new URL(url).protocol === "https:"),
  ),
});
const readSession = Schema.decodeUnknownResult(Session);

/** Returns the address of Stripe's page. */
export const openCheckout = Effect.fn("stripe.openCheckout")(function* (
  key: string,
  asked: Record<string, string>,
) {
  const response = yield* orNull(
    Effect.tryPromise({
      try: () =>
        fetch(STRIPE, {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20_000),
          body: new URLSearchParams(asked),
        }),
      catch: away,
    }),
  );
  const answer = readSession(
    response && (yield* orNull(Effect.tryPromise({ try: () => response.json(), catch: away }))),
  );
  if (response?.ok && Result.isSuccess(answer)) return answer.success.url;
  yield* Console.error(`Stripe refused to start a payment: status ${response?.status ?? "none"}`);
  return yield* noAnswer("The payment page cannot be opened now. Try again later.");
});

/** How Stripe signs: https://docs.stripe.com/webhooks#verify-manually */
export const isSigned = Effect.fnUntraced(function* (
  body: string,
  header: string,
  secret: string,
  now: Date,
) {
  const parts = header.split(",").map((part) => part.trim().split("="));
  const time = parts.find(([name]) => name === "t")?.[1] ?? "";
  // An old message with a good signature may have been recorded by somebody.
  if (!/^\d+$/.test(time) || Math.abs(now.getTime() / 1000 - Number(time)) > 5 * 60) return false;
  const text = new TextEncoder();
  const key = yield* withCrypto(() =>
    crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "verify",
    ]),
  );
  // More than one while the secret is being replaced.
  for (const [name, hex = ""] of parts)
    if (name === "v1" && /^[0-9a-f]{64}$/.test(hex)) {
      const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
      const signed = text.encode(`${time}.${body}`);
      if (yield* withCrypto(() => crypto.subtle.verify("HMAC", key, bytes, signed))) return true;
    }
  return false;
});
