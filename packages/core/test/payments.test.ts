import { afterEach, expect, test, vi } from "vitest";
import { join, location, organization, World } from "./support.ts";

afterEach(() => vi.unstubAllGlobals());
const payments = {
  secretKey: "sk_test_key",
  webhookSecret: "whsec_test",
  packs: [
    { credits: 1000, price: 1050, currency: "usd" },
    { credits: 5000, price: 6000, currency: "jpy" },
  ],
};

async function start() {
  const world = await World.start({ payments });
  const olive = await world.operator();
  const id = await organization(olive, "Harbour");
  const usage = `/organizations/${id}/usage`;
  const asked: { url: string; auth: string | null; form: URLSearchParams }[] = [];
  let answer = () => Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const request = new Request(input, init);
    asked.push({
      url: request.url,
      auth: request.headers.get("authorization"),
      form: new URLSearchParams(await request.text()),
    });
    return answer();
  });
  return {
    ...{ world, olive, id, usage, asked },
    stripeAnswers(next: () => Response) {
      answer = next;
    },
  };
}

/** What Stripe sends, signed the way its documentation describes. */
async function stripeSends(
  world: World,
  object: object,
  { type = "checkout.session.completed", secret = payments.webhookSecret, age = 0 } = {},
) {
  const body = JSON.stringify({ id: "evt_1", type, data: { object } });
  const time = Math.floor(world.ports.clock.getTime() / 1000) - age;
  const text = new TextEncoder();
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", text.encode(secret), algorithm, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, text.encode(`${time}.${body}`));
  const hex = [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const response = await world.fetch("/payments/stripe", {
    ...{ method: "POST", body, headers: { "stripe-signature": `t=${time},v1=${hex}` } },
  });
  return response.status;
}

test("an admin buys credits on Stripe's page, and they are added once it says they are paid", async () => {
  const { world, olive, id, usage, asked } = await start();
  const response = await olive.send(usage);
  const page = await response.text();
  expect(page).toContain("1,000 for $10.50");
  expect(page).toContain("5,000 for ¥6,000");
  // Chrome refuses to follow the form to another host that is not named here.
  expect(response.headers.get("content-security-policy")).toContain(
    "form-action 'self' https://checkout.stripe.com",
  );
  const sent = await olive.post(usage, { do: "buy", pack: "1000-1050-usd" });
  expect(location(sent)).toBe("https://checkout.stripe.com/c/pay/cs_1");
  const { url, auth, form } = asked[0] ?? {};
  expect([url, auth]).toEqual([
    "https://api.stripe.com/v1/checkout/sessions",
    "Bearer sk_test_key",
  ]);
  expect(form?.get("line_items[0][price_data][unit_amount]")).toBe("1050");
  const metadata = Object.fromEntries(
    ["organization", "credits", "person"].map((name) => [name, form?.get(`metadata[${name}]`)]),
  );

  const left = async () => /<dd>([\d,]+)<\/dd>/.exec(await olive.page(`/organizations/${id}`))?.[1];
  // Coming back proves nothing, and neither does a bank transfer that has only begun.
  await olive.page(`${usage}?done=paid`);
  const session = { id: "cs_1", metadata, payment_status: "unpaid" };
  expect(await stripeSends(world, session)).toBe(200);
  expect(await left()).toBe("0");
  const paid = { ...session, payment_status: "paid" };
  const later = { type: "checkout.session.async_payment_succeeded" };
  expect(await stripeSends(world, paid, later)).toBe(200);
  expect(await left()).toBe("1,000");
  // Stripe may send a message more than once, also at the same moment.
  expect(await Promise.all([stripeSends(world, paid), stripeSends(world, paid)])).toEqual([
    200, 200,
  ]);
  expect(await left()).toBe("1,000");
  expect(await olive.page(`/organizations/${id}/activity`)).toContain(
    "Added 1,000 credits: Bought",
  );
});

test("a message that Stripe did not sign, or signed long ago, adds nothing", async () => {
  const { world, olive, id } = await start();
  const paid = {
    ...{ id: "cs_2", payment_status: "paid" },
    metadata: { organization: id, credits: "1000", person: "usr_1" },
  };
  expect(await stripeSends(world, paid, { secret: "whsec_other" })).toBe(400);
  expect(await stripeSends(world, paid, { age: 301 })).toBe(400);
  const plain = { method: "POST", body: JSON.stringify(paid) };
  expect((await world.fetch("/payments/stripe", plain)).status).toBe(400);
  expect(await olive.page(`/organizations/${id}`)).not.toContain("1,000");
  // Something else that is sold through the same Stripe account.
  expect(await stripeSends(world, { id: "cs_3", payment_status: "paid", metadata: {} })).toBe(200);
  // Paid for something that is not here: asks Stripe to send it again, and is in the log.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const lost = { ...paid, metadata: { ...paid.metadata, organization: "org_none" } };
  expect(await stripeSends(world, lost)).toBe(500);
  quiet.mockRestore();
});

test("only an admin buys, only what is offered, and a refusal is explained", async () => {
  const { olive, id, usage, asked, stripeAnswers } = await start();
  const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
  expect(await mia.page(usage)).not.toContain("Buy credits");
  expect((await mia.post(usage, { do: "buy", pack: "1000-1050-usd" })).status).toBe(403);
  expect((await olive.post(usage, { do: "buy", pack: "1000-1-usd" })).status).toBe(400);
  expect(asked).toHaveLength(0);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  stripeAnswers(() =>
    Response.json({ error: { message: "Invalid key sk_test_key" } }, { status: 401 }),
  );
  await expect(olive.submit(usage, "buy", { pack: "1000-1050-usd" })).rejects.toThrow(
    "cannot be opened now",
  );
  expect(quiet.mock.calls.join()).not.toContain("sk_test_key");
  quiet.mockRestore();
});

test("without payments there is nothing to buy and nobody to tell", async () => {
  const world = await World.start();
  const olive = await world.operator();
  const id = await organization(olive);
  expect(await olive.page(`/organizations/${id}/usage`)).not.toContain("Buy credits");
  expect((await world.fetch("/payments/stripe", { method: "POST", body: "{}" })).status).toBe(404);
});

test("says that it is ready only while its database answers", async () => {
  const world = await World.start();
  expect((await world.fetch("/readyz")).status).toBe(200);
  world.ports.db = { dialect: "sqlite", batch: () => Promise.reject(new Error("gone")) };
  expect((await world.fetch("/readyz")).status).toBe(503);
  expect((await world.fetch("/healthz")).status).toBe(200);
});
