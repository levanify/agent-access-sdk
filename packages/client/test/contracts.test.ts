import { expect, test } from "vitest";
import {
  AccessError,
  ERROR_CODES,
  OUTCOMES,
  PROJECT_KINDS,
  ROLES,
  SCOPES,
} from "../src/contracts.ts";

test("the words that servers and products say to each other only become more", () => {
  // They are updated apart, and products have stored roles. Weakest first, where that matters.
  expect(ROLES).toEqual(["viewer", "commenter", "editor", "owner"]);
  expect(SCOPES).toEqual(["read", "write", "publish"]);
  expect(PROJECT_KINDS).toEqual(["work", "personal", "gateway"]);
  expect(OUTCOMES).toEqual(["ok", "refused", "denied", "failed", "unconfirmed"]);
  expect(ERROR_CODES).toMatchObject({
    ...{ invalid: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409 },
    ...{ too_many: 429, upstream: 502 },
  });
});

test("an error says its status, so that a product can pass it on", () => {
  for (const [code, status] of Object.entries(ERROR_CODES))
    expect(new AccessError(code as keyof typeof ERROR_CODES, "Why")).toMatchObject({
      ...{ code, status, message: "Why" },
    });
});
