import { test } from "vitest";

/** The value of `name`, or a skipped test and a line that says how to run it. */
export function needs(name: string, what: string): string | undefined {
  const value = process.env[name];
  if (value) return value;
  const message = `${what} not tested: ${name} is not set. Run: pnpm --filter @agent-access/node test:containers`;
  // Not console.warn, which some reporters hide.
  process.stderr.write(`${message}\n`);
  test.skip(message, () => {});
  return undefined;
}
