/** The text of a file with settings, as Node, Docker and shells read it. */
import type { Settings } from "./types.ts";

const NAMES = ["AGENT_ACCESS_URL", "AGENT_ACCESS_ID", "AGENT_ACCESS_SECRET"] as const;

const textOf = (values: object) =>
  Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
/** Only the three, in this order, whatever else is there. */
export const only = ({
  AGENT_ACCESS_URL,
  AGENT_ACCESS_ID,
  AGENT_ACCESS_SECRET,
}: Settings): Record<(typeof NAMES)[number], string> => ({
  ...{ AGENT_ACCESS_URL, AGENT_ACCESS_ID, AGENT_ACCESS_SECRET },
});
export const settingsText = (settings: Settings): string => textOf(only(settings));

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

export const valuesIn = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.split(/\r?\n/).flatMap((line) => {
      const [, name, value = ""] = LINE.exec(line) ?? [];
      return name ? [[name, value.trim().replace(/^(["'])(.*)\1$/, "$2")]] : [];
    }),
  );
/** Everything else in the text stays. */
export function withValues(text: string, values: Record<string, string>): string {
  const kept = text
    .split(/\r?\n/)
    .filter((line) => !Object.hasOwn(values, LINE.exec(line)?.[1] ?? ""))
    .join("\n")
    .trimEnd();
  return `${kept ? `${kept}\n` : ""}${textOf(values)}\n`;
}

/** Null when one of the three is missing. */
export function settingsIn({
  AGENT_ACCESS_URL,
  AGENT_ACCESS_ID,
  AGENT_ACCESS_SECRET,
}: Record<string, string>): Settings | null {
  if (!AGENT_ACCESS_URL || !AGENT_ACCESS_ID || !AGENT_ACCESS_SECRET) return null;
  return { AGENT_ACCESS_URL, AGENT_ACCESS_ID, AGENT_ACCESS_SECRET };
}
