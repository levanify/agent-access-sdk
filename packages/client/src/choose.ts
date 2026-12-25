/** The one place where a project decides who its people are. */
import { type Reaching, readAccessSettings } from "./access.ts";
import { hostApp } from "./host-app.ts";
import { justMe } from "./just-me.ts";
import { agentAccess, type People, type ProjectOptions } from "./people.ts";

/**
 * From the settings of the server:
 *
 * - `AGENT_ACCESS_URL`, `AGENT_ACCESS_ID` and `AGENT_ACCESS_SECRET`: Agent Access.
 * - `HOST_APP_SECRET` and `HOST_APP_URL`: the app that this project is part of.
 * - `OWNER_KEY`: one person.
 *
 * Exactly one of them, because two would leave open who decides.
 */
export function readPeople(
  env: Record<string, string | undefined>,
  options: ProjectOptions & Reaching & { project: string },
): People {
  const settings = readAccessSettings(env);
  const { HOST_APP_SECRET: secret, HOST_APP_URL: signInUrl, OWNER_KEY: ownerKey } = env;
  const host = secret || signInUrl;
  if ([settings, host, ownerKey].filter(Boolean).length > 1)
    throw new Error(
      "Set AGENT_ACCESS_…, HOST_APP_… or OWNER_KEY, and only one of them. They decide who your people are.",
    );
  if (settings) return agentAccess({ ...options, settings });
  if (host) {
    if (!secret || !signInUrl) throw new Error("Set both HOST_APP_SECRET and HOST_APP_URL.");
    return hostApp({ ...options, secret, signInUrl });
  }
  if (!ownerKey)
    throw new Error("Set OWNER_KEY to use this alone, or AGENT_ACCESS_… to use it with others.");
  return justMe({ ...options, ownerKey });
}
