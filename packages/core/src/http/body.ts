/** Bodies that we have no reason to trust. */
import { Effect, Schema, Stream } from "effect";
import { refused } from "../errors.ts";

/** Enough for any form, registration or client metadata document we accept. */
const MAX_BODY = 64 * 1024;

/** Its sender left, or it was read before. */
class BodyBroken extends Schema.TaggedError<BodyBroken, { readonly brand: unique symbol }>()(
  "BodyBroken",
  { cause: Schema.Defect() },
) {}

/** Read a body without letting its sender decide how much. */
export const readText = Effect.fn("body.readText")(function* (
  { body }: Request | Response,
  limit = MAX_BODY,
) {
  if (!body) return "";
  const decoder = new TextDecoder();
  const read = yield* Stream.fromReadableStream({
    evaluate: () => body,
    onError: (cause) => new BodyBroken({ cause }),
  }).pipe(
    Stream.runFoldEffect(
      () => ({ text: "", size: 0 }),
      ({ text, size }, chunk: Uint8Array) => {
        const now = size + chunk.byteLength;
        return now > limit
          ? Effect.fail(refused("limit", `The body is larger than ${limit} bytes.`))
          : Effect.succeed({ text: text + decoder.decode(chunk, { stream: true }), size: now });
      },
    ),
    Effect.catchTag("BodyBroken", ({ cause }) => Effect.die(cause)),
  );
  return read.text + decoder.decode();
});
