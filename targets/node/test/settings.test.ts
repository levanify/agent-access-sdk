import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { readSettings } from "../src/settings.ts";

const DATA_DIR = await mkdtemp(join(tmpdir(), "agent-access-settings-"));
afterAll(() => rm(DATA_DIR, { recursive: true }));

const production = {
  NODE_ENV: "production",
  DATA_DIR,
  APP_ORIGIN: "https://access.example.com",
  MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  OWNER_KEY: "0123456789abcdef01234567",
};
const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
const entra = {
  OIDC_ISSUER: "https://login.microsoftonline.com/8f1c/v2.0",
  OIDC_CLIENT_ID: "id",
  OIDC_CLIENT_SECRET: "secret",
};

const stripe = {
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_x",
  CREDIT_PACKS: "1000 = 10.50 usd, 5000=6000 JPY,20=5 eur, 9=1500000 idr",
};

test("prices are read in the smallest unit of their currency", () => {
  const { config } = readSettings({ ...production, ...stripe, CREDITS: "on" });
  expect(config.payments?.packs).toEqual([
    { credits: 1000, price: 1050, currency: "usd" },
    { credits: 5000, price: 6000, currency: "jpy" },
    { credits: 20, price: 500, currency: "eur" },
    // Nobody pays in sen, and Stripe counts them all the same.
    { credits: 9, price: 150_000_000, currency: "idr" },
  ]);
});

test("an enterprise server and a consumer server differ only in settings", () => {
  const company = {
    ...entra,
    OIDC_ORGANIZATION: "Contoso",
    OIDC_DOMAINS: "Contoso.com, contoso.sg",
  };
  expect(readSettings({ ...production, ...company }).config).toMatchObject({
    signUp: "invited",
    credits: false,
    providers: [
      {
        id: "company",
        label: "Contoso",
        organization: "Contoso",
        domains: ["contoso.com", "contoso.sg"],
      },
    ],
  });
  expect(
    readSettings({ ...production, ...google, SIGN_UP: "anyone", CREDITS: "on" }).config,
  ).toMatchObject({ signUp: "anyone", credits: true, providers: [{ id: "google" }] });
});

test("the server opens at most five connections to the database, or as many as it is told", () => {
  const pool = (env: object) => readSettings({ ...production, ...env }).databasePool;
  expect([pool({}), pool({ DATABASE_POOL: "" }), pool({ DATABASE_POOL: "12" })]).toEqual([
    5, 5, 12,
  ]);
});

test("production never prints the owner key", () => {
  expect(readSettings(production)).toMatchObject({ showOwnerKey: false, trustProxy: false });
});

test.each([
  ["open sign-up without a provider", { SIGN_UP: "anyone" }, /needs a sign-in provider/],
  ["half of Google's keys", { GOOGLE_CLIENT_ID: "id" }, /GOOGLE_CLIENT_SECRET/],
  [
    "Entra's address for every company",
    { ...entra, OIDC_ISSUER: "https://login.microsoftonline.com/common/v2.0" },
    /name your own tenant/,
  ],
  ["plain http", { APP_ORIGIN: "http://access.example.com" }, /https/],
  ["a path", { APP_ORIGIN: "https://example.com/access" }, /only a scheme and host/],
  ["a short key", { OWNER_KEY: "short" }, /at least 24/],
  ["half of the mail settings", { SMTP_URL: "smtps://me:pw@smtp.example.com" }, /MAIL_FROM/],
  ["a mail server that is none", { SMTP_URL: "https://x", MAIL_FROM: "a@b.example" }, /smtps:/],
  ["payments without credits", stripe, /CREDITS=on/],
  ["half of Stripe's keys", { ...stripe, CREDITS: "on", STRIPE_SECRET_KEY: "" }, /STRIPE_SECRET/],
  ...[
    "1000",
    "1000 = 10.5 usd",
    "0 = 1.00 usd",
    "10 = 10.50 jpy",
    "10 = 1.00 isk",
    "10 = 1 kwd",
  ].map((packs): [string, Record<string, string>, RegExp] => [
    `the pack "${packs}"`,
    { ...stripe, CREDITS: "on", CREDIT_PACKS: packs },
    /CREDIT_PACKS must be like/,
  ]),
  ["the setting that 0.2 had for Kit", { KIT_POLICY: "{}" }, /agent-access permit/],
  ["no connections to the database", { DATABASE_POOL: "0" }, /DATABASE_POOL must be .* 1 to 100/],
  ["a port that is none", { PORT: "x" }, /PORT must be a number from 1 to 65535, not "x"/],
  ["a word it does not know", { CREDITS: "yes" }, /off or on/],
])("refuses %s", (_, change, message) => {
  expect(() => readSettings({ ...production, ...change })).toThrow(message);
});

test("the keys that are made for a first try are for this user only, also in another program", async () => {
  const { config } = readSettings({ DATA_DIR });
  expect(readSettings({ DATA_DIR }).config.masterKey).toBe(config.masterKey);
  expect((await stat(join(DATA_DIR, "keys.json"))).mode & 0o777).toBe(0o600);
});
