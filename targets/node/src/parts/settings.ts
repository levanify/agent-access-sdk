/** What the server is told: from the environment, and from the keys that it made for a first try. */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type Config,
  configOf,
  type Env,
  isLocalHost,
  SettingsWrong,
} from "@agent-access/core/effect";
import { Effect, Schema } from "effect";
import { failed } from "../errors.ts";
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
  /** Write one line for each request of a project. */
  audit?: boolean;
  /** Links are shown and not sent when absent. */
  mail?: MailSettings | undefined;
  /**
   * Print the owner key at start: only one that was made here, which nobody knows yet, and only for a
   * server that only this machine can reach. What is printed often ends up in a log file.
   */
  showOwnerKey: boolean;
}

const wrong = (message: string) => new SettingsWrong({ message });

export const settingsOf = Effect.fn("settings.settingsOf")(function* (env: Env) {
  const production = env.NODE_ENV === "production";
  const port = yield* readNumber(env, "PORT", PORT, 65_535);
  const dataDir = resolve(env.DATA_DIR || "./.local");
  const complete = production
    ? env
    : { ...(yield* developmentDefaults(port, dataDir, env)), ...given(env) };
  const config = yield* Effect.fromResult(configOf(complete, { production }));
  return {
    config,
    port,
    trustProxy: env.TRUST_PROXY === "1",
    dataDir,
    databaseUrl: env.DATABASE_URL || undefined,
    databasePool: yield* readNumber(env, "DATABASE_POOL", 5, 100),
    audit: env.AGENT_ACCESS_AUDIT === "1",
    mail: yield* readMail(env),
    showOwnerKey: !production && !env.OWNER_KEY && isLocalHost(new URL(config.appOrigin).hostname),
  } satisfies Settings;
});

const given = (env: Env): Env => Object.fromEntries(Object.entries(env).filter(([, v]) => v));

const Keys = Schema.fromJsonString(
  Schema.Struct({ MASTER_KEY: Schema.String, OWNER_KEY: Schema.String }),
);

/** Nothing to set for a first try. The keys are made once and kept, so sessions survive a restart. */
const developmentDefaults = Effect.fnUntraced(function* (port: number, dataDir: string, env: Env) {
  const defaults = { APP_ORIGIN: `http://localhost:${port}` };
  if (env.MASTER_KEY && env.OWNER_KEY) return defaults;
  const file = join(dataDir, "keys.json");
  const keys = {
    MASTER_KEY: randomBytes(32).toString("base64"),
    OWNER_KEY: randomBytes(24).toString("hex"),
  };
  const isNew = yield* Effect.try({
    try: () => {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600, flag: "wx" });
      return true;
    },
    catch: failed,
  }).pipe(
    Effect.catchTag("SystemFailed", (failure) =>
      isTaken(failure.cause) ? Effect.succeed(false) : Effect.fail(failure),
    ),
  );
  if (isNew) return { ...defaults, ...keys };
  const text = yield* Effect.try({ try: () => readFileSync(file, "utf8"), catch: failed });
  const kept = yield* Schema.decodeUnknownEffect(Keys)(text).pipe(
    // Says nothing of what is in there, which are keys.
    Effect.catchTag("SchemaError", () =>
      wrong(`${file} does not hold the two keys any more. Bring it back, or remove it.`),
    ),
  );
  return { ...defaults, ...kept };
});
const isTaken = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "EEXIST";

const readMail = Effect.fnUntraced(function* ({ SMTP_URL: url, MAIL_FROM: from }: Env) {
  if (!url && !from) return undefined;
  if (!url || !from) return yield* wrong("Email needs SMTP_URL and MAIL_FROM together.");
  const parsed = URL.canParse(url) ? new URL(url) : null;
  // Says nothing of what was given, which holds a password.
  if (!parsed?.hostname || !/^smtps?:$/.test(parsed.protocol))
    return yield* wrong("SMTP_URL must be like smtps://user:password@smtp.example.com.");
  return { url, from } satisfies MailSettings;
});

/** One above the port of Agent Sites, so that both can run on one computer. */
const PORT = 8788;
const readNumber = Effect.fnUntraced(function* (
  env: Env,
  name: string,
  usual: number,
  most: number,
) {
  const number = Number(env[name] || usual);
  if (Number.isInteger(number) && number > 0 && number <= most) return number;
  return yield* wrong(`${name} must be a number from 1 to ${most}, not "${env[name]}".`);
});
