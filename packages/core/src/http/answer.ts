/** What both APIs share: a JSON body in, and JSON or a refusal out. */
import type { ErrorCode } from "@agent-access/client";
import type { AccessFailure } from "@agent-access/client/effect";
import type { Problem } from "@agent-kit/product/effect/schema";
import { Effect, Schema } from "effect";
import { type DatabaseFailed, refused } from "../errors.ts";
import { readText } from "./body.ts";
import { json } from "./respond.ts";

export const refuse = (code: ErrorCode, message: string, status: number, headers = {}) =>
  json({ error: { code, message } }, status, headers);

export const wrong = (problem: Problem | undefined) =>
  refused("invalid", `${problem?.path.join(".") || "The body"}: ${problem?.message}`);

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const answer = <R>(
  request: Request,
  run: (body: unknown) => Effect.Effect<unknown, AccessFailure | DatabaseFailed, R>,
) =>
  readText(request).pipe(
    Effect.flatMap((text) =>
      Effect.catchTag(decode(text), "SchemaError", () =>
        Effect.fail(refused("invalid", "The body must be JSON.")),
      ),
    ),
    Effect.flatMap(run),
    Effect.map((given) => json(given)),
    Effect.catchTags({ AccessRefused: refusal, AccessUnreachable: refusal }),
  );
const refusal = ({ code, message, status }: AccessFailure) =>
  Effect.succeed(refuse(code, message, status));
