/**
 * Buying credits with Stripe Checkout. People pay on Stripe's page, and credits are added when Stripe
 * says so in a signed message: coming back to our page proves nothing.
 */

import { Console, Effect, Result, Schema } from "effect";
import { grantCredits } from "./directory/credits.ts";
import { administer } from "./directory/organizations.ts";
import type { Account } from "./directory/types.ts";
import { noAnswer, refused } from "./errors.ts";
import { currentTime, Settings } from "./host.ts";
import { readText } from "./http/body.ts";
import { json } from "./http/respond.ts";
import type { Pack } from "./ports.ts";
import { withCrypto } from "./tokens.ts";

const STRIPE = "https://api.stripe.com/v1/checkout/sessions";
export const CHECKOUT = new URL("https://checkout.stripe.com");

/** Names a pack in a form. One whose price was changed meanwhile is not found. */
export const packKey = ({ credits, price, currency }: Pack) => `${credits}-${price}-${currency}`;

class StripeAway extends Schema.TaggedError<StripeAway, { readonly brand: unique symbol }>()(
  "StripeAway",
  {},
) {}
/** Null when nothing came. Why does not matter, and could quote what was asked. */
const fromStripe = <A>(ask: () => Promise<A>) =>
  Effect.tryPromise({ try: ask, catch: () => new StripeAway() }).pipe(
    Effect.catchTag("StripeAway", () => Effect.succeed(null)),
  );

const Session = Schema.Struct({
  url: Schema.String.check(
    Schema.makeFilter((url) => URL.canParse(url) && new URL(url).protocol === "https:"),
  ),
});
const readSession = Schema.decodeUnknownResult(Session);

/** Returns the address of Stripe's page. */
export const startCheckout = Effect.fn("payments.startCheckout")(function* (
  by: Account,
  organization: string,
  key: string,
) {
  const { name } = yield* administer(by, organization);
  const { payments, appOrigin } = yield* Settings;
  const pack = payments?.packs.find((each) => packKey(each) === key);
  if (!payments || !pack)
    return yield* refused("invalid", "This offer has changed. Reload the page and choose again.");
  const back = `${appOrigin}/organizations/${organization}/usage`;
  const response = yield* fromStripe(() =>
    fetch(STRIPE, {
      method: "POST",
      headers: { authorization: `Bearer ${payments.secretKey}` },
      signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({
        mode: "payment",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": pack.currency,
        "line_items[0][price_data][unit_amount]": String(pack.price),
        "line_items[0][price_data][product_data][name]": `${pack.credits} credits for ${name}`,
        "metadata[organization]": organization,
        "metadata[credits]": String(pack.credits),
        "metadata[person]": by.id,
        customer_email: by.email,
        success_url: `${back}?done=paid`,
        cancel_url: back,
      }),
    }),
  );
  const answer = readSession(response && (yield* fromStripe(() => response.json())));
  if (response?.ok && Result.isSuccess(answer)) return answer.success.url;
  yield* Console.error(`Stripe refused to start a payment: status ${response?.status ?? "none"}`);
  return yield* noAnswer("The payment page cannot be opened now. Try again later.");
});

/** What we read of `checkout.session.completed` and `checkout.session.async_payment_succeeded`. */
const Filled = Schema.String.check(Schema.isMinLength(1));
const Paid = Schema.Struct({
  type: Schema.Literals(["checkout.session.completed", "checkout.session.async_payment_succeeded"]),
  data: Schema.Struct({
    object: Schema.Struct({
      id: Filled,
      payment_status: Schema.String,
      metadata: Schema.Struct({
        organization: Filled,
        // Stripe sends it back as the text that we gave.
        credits: Schema.Unknown.check(
          Schema.makeFilter((credits) => Number.isFinite(Number(credits)) && Number(credits) > 0),
        ),
        person: Filled,
      }),
    }),
  }),
});
const readMessage = Schema.decodeUnknownResult(Paid);
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** `POST /payments/stripe`. Any answer but a 2xx makes Stripe send the message again, for days. */
export const stripeMessage = Effect.fn("payments.stripeMessage")(function* (request: Request) {
  const { payments } = yield* Settings;
  if (!payments) return json({ error: "Payments are off." }, 404);
  if (request.method !== "POST") return json({ error: "Use POST." }, 405, { Allow: "POST" });
  const body = yield* readText(request, 512 * 1024).pipe(
    Effect.catchTag("AccessRefused", () => Effect.succeed(null)),
  );
  if (body === null) return json({ error: "Too large." }, 413);
  const signature = request.headers.get("stripe-signature") ?? "";
  if (!(yield* isSigned(body, signature, payments.webhookSecret, yield* currentTime)))
    return json({ error: "The signature is wrong or too old." }, 400);
  const message = readMessage(
    yield* Effect.catchTag(decode(body), "SchemaError", () =>
      Effect.die(new Error("Stripe signed something that is no JSON.")),
    ),
  );
  // Something else of the same Stripe account, or a bank transfer that is still under way.
  if (Result.isFailure(message) || message.success.data.object.payment_status !== "paid")
    return json({ received: true });
  const { id, metadata } = message.success.data.object;
  yield* grantCredits(metadata.person, metadata.organization, {
    credits: Number(metadata.credits),
    note: "Bought",
    reference: `stripe:${id}`,
  }).pipe(
    Effect.catchTag("AccessRefused", (refusal) =>
      // Sent twice, which happens: it was added the first time.
      refusal.code === "conflict" ? Effect.void : Effect.fail(refusal),
    ),
  );
  return json({ received: true });
});

/** How Stripe signs: https://docs.stripe.com/webhooks#verify-manually */
const isSigned = Effect.fnUntraced(function* (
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
