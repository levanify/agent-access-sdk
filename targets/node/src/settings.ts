import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Config, ConfigError, type Env, isLocalHost, readConfig } from "@agent-access/core";
import type { MailSettings } from "./mail.ts";

export interface Settings {
  config: Config;
  port: number;
  trustProxy: boolean;
  dataDir: string;
  /** Postgres; SQLite in `dataDir` when absent. */
  databaseUrl?: string | undefined;
  /** The most connections to Postgres. */
  databasePool: number;
  /** Links are shown and not sent when absent. */
  mail?: MailSettings | undefined;
  /**
   * Print the owner key at start: only one that was made here, which nobody knows yet, and only for a
   * server that only this machine can reach. What is printed often ends up in a log file.
   */
  showOwnerKey: boolean;
}

export function readSettings(env: Env): Settings {
  const production = env.NODE_ENV === "production";
  const port = readNumber(env, "PORT", PORT, 65_535);
  const dataDir = resolve(env.DATA_DIR || "./.local");
  const complete = production ? env : { ...developmentDefaults(port, dataDir, env), ...given(env) };
  const config = readConfig(complete, { production });
  return {
    config,
    port,
    trustProxy: env.TRUST_PROXY === "1",
    dataDir,
    databaseUrl: env.DATABASE_URL || undefined,
    databasePool: readNumber(env, "DATABASE_POOL", 5, 100),
    mail: readMail(env),
    showOwnerKey: !production && !env.OWNER_KEY && isLocalHost(new URL(config.appOrigin).hostname),
  };
}

const given = (env: Env): Env => Object.fromEntries(Object.entries(env).filter(([, v]) => v));

/** Nothing to set for a first try. The keys are made once and kept, so sessions survive a restart. */
function developmentDefaults(port: number, dataDir: string, env: Env): Env {
  const defaults = { APP_ORIGIN: `http://localhost:${port}` };
  if (env.MASTER_KEY && env.OWNER_KEY) return defaults;
  const file = join(dataDir, "keys.json");
  mkdirSync(dataDir, { recursive: true });
  const keys = {
    MASTER_KEY: randomBytes(32).toString("base64"),
    OWNER_KEY: randomBytes(24).toString("hex"),
  };
  try {
    writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return { ...defaults, ...(JSON.parse(readFileSync(file, "utf8")) as typeof keys) };
  }
  return { ...defaults, ...keys };
}

function readMail({ SMTP_URL: url, MAIL_FROM: from }: Env): MailSettings | undefined {
  if (!url && !from) return undefined;
  if (!url || !from) throw new ConfigError("Email needs SMTP_URL and MAIL_FROM together.");
  const parsed = URL.canParse(url) ? new URL(url) : null;
  // Says nothing of what was given, which holds a password.
  if (!parsed?.hostname || !/^smtps?:$/.test(parsed.protocol))
    throw new ConfigError("SMTP_URL must be like smtps://user:password@smtp.example.com.");
  return { url, from };
}

/** One above the port of Agent Sites, so that both can run on one computer. */
const PORT = 8788;
function readNumber(env: Env, name: string, usual: number, most: number): number {
  const number = Number(env[name] || usual);
  if (Number.isInteger(number) && number > 0 && number <= most) return number;
  throw new ConfigError(`${name} must be a number from 1 to ${most}, not "${env[name]}".`);
}
