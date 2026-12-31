/** What several forms of the portal have in common. */
import { SCOPES } from "@agent-access/client";
import { Effect } from "effect";
import { refused } from "../../errors.ts";

export const readAmount = (text: string | null) => {
  const value = text?.trim().replaceAll(",", "");
  return value ? Number(value) : null;
};

export const chosenScopes = Effect.fnUntraced(function* (form: URLSearchParams) {
  const scopes = SCOPES.filter((scope) => form.getAll("scope").includes(scope));
  if (scopes.length) return scopes;
  return yield* refused("invalid", "Leave at least one thing checked that agents may do.");
});
