/** The settings of a product, in a file. */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Effect } from "effect";
import { valuesIn, withValues } from "../env.ts";
import { failed } from "../errors.ts";

/** Empty when there is no such file. */
const textIn = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");

export const readEnv = Effect.fn("file.readEnv")((file: string) =>
  Effect.try({ try: () => valuesIn(textIn(file)), catch: failed }),
);

/** Everything else in the file stays. Only this user can read it, because it holds secrets. */
export const writeEnv = Effect.fn("file.writeEnv")((file: string, values: Record<string, string>) =>
  Effect.try({
    try: () => {
      const text = withValues(textIn(file), values);
      mkdirSync(dirname(file), { recursive: true });
      // Before the secret is in it, for a file that others could read.
      if (existsSync(file)) chmodSync(file, 0o600);
      writeFileSync(file, text, { mode: 0o600 });
    },
    catch: failed,
  }),
);
