/**
 * Buying credits with Stripe Checkout. People pay on Stripe's page, and credits are added when Stripe
 * says so in a signed message: coming back to our page proves nothing.
 */

import { AccessError } from "@agent-access/client";
import { z } from "zod";
import { readText } from "./auth/request.ts";
import { grantCredits } from "./directory/credits.ts";
import { administer } from "./directory/organizations.ts";
import type { Account } from "./directory/people.ts";
import { json } from "./http/respond.ts";
import type { Context, Pack } from "./ports.ts";
import { ask } from "./promises.ts";

const STRIPE = "https://api.stripe.com/v1/checkout/sessions";
export const CHECKOUT = new URL("https://checkout.stripe.com");

/** Names a pack in a form. One whose price was changed meanwhile is not found. */
export const packKey = ({ credits, price, currency }: Pack) => `${credits}-${price}-${currency}`;

/** Returns the address of Stripe's page. */
export async function startCheckout(
  ctx: Context,
  by: Account,
  organization: string,
  key: string,
): Promise<string> {
  const { name } = await ask(ctx, administer(by, organization));
  const { payments, appOrigin } = ctx.config;
  const pack = payments?.packs.find((each) => packKey(each) === key);
  if (!payments || !pack)
    throw new AccessError("invalid", "This offer has changed. Reload the page and choose again.");
  const back = `${appOrigin}/organizations/${organization}/usage`;
  const response = await fetch(STRIPE, {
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
  }).catch(() => null);
  const answer = Session.safeParse(await response?.json().catch(() => null));
  if (!response?.ok || !answer.success) {
    console.error(`Stripe refused to start a payment: status ${response?.status ?? "none"}`);
    throw new AccessError("upstream", "The payment page cannot be opened now. Try again later.");
  }
  return answer.data.url;
}
const Session = z.object({
  url: z.string().refine((url) => URL.canParse(url) && new URL(url).protocol === "https:"),
});

/** What we read of `checkout.session.completed` and `checkout.session.async_payment_succeeded`. */
const Paid = z.object({
  type: z.enum(["checkout.session.completed", "checkout.session.async_payment_succeeded"]),
  data: z.object({
    object: z.object({
      id: z.string().min(1),
      payment_status: z.string(),
      metadata: z.object({
        organization: z.string().min(1),
        credits: z.coerce.number().positive(),
        person: z.string().min(1),
      }),
    }),
  }),
});

/** `POST /payments/stripe`. Any answer but a 2xx makes Stripe send the message again, for days. */
export async function stripeMessage(ctx: Context, request: Request): Promise<Response> {
  const { payments } = ctx.config;
  if (!payments) return json({ error: "Payments are off." }, 404);
  if (request.method !== "POST") return json({ error: "Use POST." }, 405, { Allow: "POST" });
  const body = await readText(request, 512 * 1024).catch((error: unknown) => {
    if (error instanceof AccessError) return null;
    throw error;
  });
  if (body === null) return json({ error: "Too large." }, 413);
  const signature = request.headers.get("stripe-signature") ?? "";
  if (!(await isSigned(body, signature, payments.webhookSecret, ctx.ports.now())))
    return json({ error: "The signature is wrong or too old." }, 400);
  const message = Paid.safeParse(JSON.parse(body));
  // Something else of the same Stripe account, or a bank transfer that is still under way.
  if (!message.success || message.data.data.object.payment_status !== "paid")
    return json({ received: true });
  const { id, metadata } = message.data.data.object;
  await ask(
    ctx,
    grantCredits(metadata.person, metadata.organization, {
      credits: metadata.credits,
      note: "Bought",
      reference: `stripe:${id}`,
    }),
  ).catch((error: unknown) => {
    // Sent twice, which happens: it was added the first time.
    if (!(error instanceof AccessError && error.code === "conflict")) throw error;
  });
  return json({ received: true });
}

/** How Stripe signs: https://docs.stripe.com/webhooks#verify-manually */
async function isSigned(body: string, header: string, secret: string, now: Date) {
  const parts = header.split(",").map((part) => part.trim().split("=") as [string, string?]);
  const time = parts.find(([name]) => name === "t")?.[1] ?? "";
  // An old message with a good signature may have been recorded by somebody.
  if (!/^\d+$/.test(time) || Math.abs(now.getTime() / 1000 - Number(time)) > 5 * 60) return false;
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    text.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  // More than one while the secret is being replaced.
  for (const [name, hex = ""] of parts)
    if (name === "v1" && /^[0-9a-f]{64}$/.test(hex)) {
      const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
      if (await crypto.subtle.verify("HMAC", key, bytes, text.encode(`${time}.${body}`)))
        return true;
    }
  return false;
}
