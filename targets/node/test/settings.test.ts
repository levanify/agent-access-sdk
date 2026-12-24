import { mkdtemp, rm } from "node:fs/promises";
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
  ["a word it does not know", { CREDITS: "yes" }, /off or on/],
])("refuses %s", (_, change, message) => {
  expect(() => readSettings({ ...production, ...change })).toThrow(message);
});
