/** The one place where a project decides who its people are. */
import { Config, Effect, Option, Redacted, Result } from "effect";
import { WrongSettings } from "./errors.ts";

/** The settings of a server, as text. An empty one counts as not set. */
export type Settings = Partial<Record<(typeof NAMES)[number], string | undefined>>;
const ACCESS = ["AGENT_ACCESS_URL", "AGENT_ACCESS_ID", "AGENT_ACCESS_SECRET"] as const;
const NAMES = [...ACCESS, "HOST_APP_SECRET", "HOST_APP_URL", "OWNER_KEY"] as const;

export type Choice =
  | {
      readonly kind: "access";
      readonly url: string;
      readonly id: string;
      readonly secret: Redacted.Redacted;
    }
  | { readonly kind: "host"; readonly secret: Redacted.Redacted; readonly signInUrl: string }
  | { readonly kind: "me"; readonly ownerKey: Redacted.Redacted };

const wrong = (message: string) => Result.fail(new WrongSettings({ message }));

/**
 * Null when nothing is set: the project then runs without Agent Access. Half of the settings is a
 * mistake, and running on would leave the project open.
 */
export function accessChoice(
  settings: Settings,
): Result.Result<Extract<Choice, { kind: "access" }> | null, WrongSettings> {
  const missing = ACCESS.filter((name) => !settings[name]);
  if (missing.length === ACCESS.length) return Result.succeed(null);
  if (missing.length) return wrong(`Set ${missing.join(" and ")} too, or none of the three.`);
  const [url = "", id = "", secret = ""] = ACCESS.map((name) => settings[name]);
  return Result.succeed({ kind: "access", url, id, secret: Redacted.make(secret) });
}

/** Exactly one kind, because two would leave open who decides. */
export function choose(settings: Settings): Result.Result<Choice, WrongSettings> {
  const access = accessChoice(settings);
  if (Result.isFailure(access)) return Result.fail(access.failure);
  const { HOST_APP_SECRET: secret, HOST_APP_URL: signInUrl, OWNER_KEY: ownerKey } = settings;
  const host = secret || signInUrl;
  if ([access.success, host, ownerKey].filter(Boolean).length > 1)
    return wrong(
      "Set AGENT_ACCESS_…, HOST_APP_… or OWNER_KEY, and only one of them. They decide who your people are.",
    );
  if (access.success) return Result.succeed(access.success);
  if (host) {
    if (!secret || !signInUrl) return wrong("Set both HOST_APP_SECRET and HOST_APP_URL.");
    return Result.succeed({ kind: "host", secret: Redacted.make(secret), signInUrl });
  }
  if (!ownerKey)
    return wrong("Set OWNER_KEY to use this alone, or AGENT_ACCESS_… to use it with others.");
  return Result.succeed({ kind: "me", ownerKey: Redacted.make(ownerKey) });
}

const setting = (name: (typeof NAMES)[number]) =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((value) => Option.getOrUndefined(Option.map(value, Redacted.value))),
  );
/** What the server's settings choose. */
export const chosen = Effect.gen(function* () {
  const settings = yield* Config.all({
    AGENT_ACCESS_URL: setting("AGENT_ACCESS_URL"),
    AGENT_ACCESS_ID: setting("AGENT_ACCESS_ID"),
    AGENT_ACCESS_SECRET: setting("AGENT_ACCESS_SECRET"),
    HOST_APP_SECRET: setting("HOST_APP_SECRET"),
    HOST_APP_URL: setting("HOST_APP_URL"),
    OWNER_KEY: setting("OWNER_KEY"),
  });
  return yield* Effect.fromResult(choose(settings));
});
