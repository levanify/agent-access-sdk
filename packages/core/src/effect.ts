/** The entry for a host that is written with Effect itself. */
export { configOf, type Env } from "./config.ts";
export { DatabaseFailed, GuardFailed, MailFailed, SettingsWrong } from "./errors.ts";
export { isLocalHost } from "./network.ts";
export type * from "./ports.ts";
