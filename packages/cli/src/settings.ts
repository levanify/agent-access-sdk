/** The settings of a product, in a file that Node, Docker and shells can read. */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What Agent Access gives to a product that is connected. */
export interface Settings {
  AGENT_ACCESS_URL: string;
  AGENT_ACCESS_ID: string;
  AGENT_ACCESS_SECRET: string;
}
const NAMES = ["AGENT_ACCESS_URL", "AGENT_ACCESS_ID", "AGENT_ACCESS_SECRET"] as const;

const textOf = (values: object) =>
  Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
export const settingsText = ({
  AGENT_ACCESS_URL,
  AGENT_ACCESS_ID,
  AGENT_ACCESS_SECRET,
}: Settings) => textOf({ AGENT_ACCESS_URL, AGENT_ACCESS_ID, AGENT_ACCESS_SECRET });

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/** Empty when there is no such file. */
export function readEnv(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  return Object.fromEntries(
    lines.flatMap((line) => {
      const [, name, value = ""] = LINE.exec(line) ?? [];
      return name ? [[name, value.trim().replace(/^(["'])(.*)\1$/, "$2")]] : [];
    }),
  );
}
/** Everything else in the file stays. Only this user can read it, because it holds secrets. */
export function writeEnv(file: string, values: Record<string, string>): void {
  const kept = existsSync(file)
    ? readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((line) => !Object.hasOwn(values, LINE.exec(line)?.[1] ?? ""))
        .join("\n")
        .trimEnd()
    : "";
  mkdirSync(dirname(file), { recursive: true });
  // Before the secret is in it, for a file that others could read.
  if (existsSync(file)) chmodSync(file, 0o600);
  writeFileSync(file, `${kept ? `${kept}\n` : ""}${textOf(values)}\n`, { mode: 0o600 });
}

/** Null when one of the three is missing. */
export function readSettings(file: string): Settings | null {
  const all = readEnv(file);
  const found = NAMES.map((name) => [name, all[name]]);
  return found.every(([, value]) => value) ? (Object.fromEntries(found) as Settings) : null;
}
export const writeSettings = (file: string, settings: Settings): void =>
  writeEnv(file, Object.fromEntries(NAMES.map((name) => [name, settings[name]])));
