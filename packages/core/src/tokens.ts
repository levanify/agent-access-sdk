/** Ids, tokens and what is kept of them. */
import { Effect, Schema } from "effect";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

const random = (length: number) =>
  Effect.sync(() => {
    let out = "";
    while (out.length < length)
      for (const byte of crypto.getRandomValues(new Uint8Array(length)))
        if (byte < 252 && out.length < length) out += ALPHABET[byte % 36];
    return out;
  });

/** `org_k3v9…`: 20 characters of 36, about 103 bits. */
export const newId = (prefix: string) => Effect.map(random(20), (text) => `${prefix}_${text}`);

/** For links, codes and keys. About 206 bits. */
export const newToken = (prefix: string) => Effect.map(random(40), (text) => `${prefix}_${text}`);

/** WebCrypto does not fail with what we give it. If it does, it is a bug of ours. */
class CryptoFailed extends Schema.TaggedError<CryptoFailed, { readonly brand: unique symbol }>()(
  "CryptoFailed",
  { cause: Schema.Defect() },
) {}
export const withCrypto = <A>(work: () => Promise<A>): Effect.Effect<A> =>
  Effect.tryPromise({ try: work, catch: (cause) => new CryptoFailed({ cause }) }).pipe(
    Effect.catchTag("CryptoFailed", ({ cause }) => Effect.die(cause)),
  );

/** Tokens are stored only as this. */
export const hashToken = (token: string): Effect.Effect<string> =>
  Effect.map(
    withCrypto(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
    (digest) => hex(new Uint8Array(digest)),
  );

/** Compares hashes byte by byte to the end, so the time taken says nothing about the key. */
export const sameText = Effect.fnUntraced(function* (given: string, wanted: string) {
  const a = yield* hashToken(given);
  const b = yield* hashToken(wanted);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
});

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
