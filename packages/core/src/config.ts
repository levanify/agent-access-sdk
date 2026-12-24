/** Reads and checks `Config` from environment variables. */
import type { Config, Provider } from "./ports.ts";

export type Env = Record<string, string | undefined>;

/** Something the person starting the server must fix. The message says which variable to set. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/** The development server: this machine only, so weak settings cannot expose anything. */
export const isLocalHost = (hostname: string) =>
  hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1";

export function readConfig(env: Env, options: { production: boolean }): Config {
  const app = parseOrigin(
    need(env, "APP_ORIGIN", "this server's address: https://access.example.com"),
  );
  if ((options.production || !isLocalHost(app.hostname)) && app.protocol !== "https:")
    throw new ConfigError(`APP_ORIGIN must start with https:// in production, not ${app.origin}.`);

  const masterKey = need(env, "MASTER_KEY", "32 random bytes in base64: openssl rand -base64 32");
  if (keyBytes(masterKey) < 32)
    throw new ConfigError(
      "MASTER_KEY must be at least 32 random bytes in base64. Make one with: openssl rand -base64 32",
    );
  const ownerKey = need(env, "OWNER_KEY", "the key for the first sign-in: openssl rand -hex 24");
  if (ownerKey.length < 24)
    throw new ConfigError(
      "OWNER_KEY must be at least 24 characters, because its holder runs this server. " +
        "Make one with: openssl rand -hex 24",
    );

  const [google, company] = [readGoogle(env), readCompany(env)];
  const providers = [google, company].filter((found) => found !== null);
  const signUp = choice(env, "SIGN_UP", ["invited", "anyone"]);
  // Whoever runs that provider could otherwise sign in with the address of anybody here.
  if (company && !company.domains && (google || signUp === "anyone"))
    throw new ConfigError(
      "Set OIDC_DOMAINS to the email domains of the company, such as contoso.com, because people " +
        "from elsewhere can sign in to this server too.",
    );
  if (signUp === "anyone" && !providers.length)
    throw new ConfigError(
      "SIGN_UP=anyone needs a sign-in provider, because this server cannot check addresses itself. " +
        "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or OIDC_ISSUER and its two keys.",
    );
  return {
    appOrigin: app.origin,
    masterKey,
    ownerKey,
    signUp,
    credits: choice(env, "CREDITS", ["off", "on"]) === "on",
    providers,
  };
}

function readGoogle(env: Env): Provider | null {
  if (!env.GOOGLE_CLIENT_ID && !env.GOOGLE_CLIENT_SECRET) return null;
  const why = "Google sign-in needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET together";
  return {
    id: "google",
    label: "Google",
    issuer: "https://accounts.google.com",
    clientId: need(env, "GOOGLE_CLIENT_ID", why),
    clientSecret: need(env, "GOOGLE_CLIENT_SECRET", why),
  };
}

function readCompany(env: Env): Provider | null {
  if (!env.OIDC_ISSUER && !env.OIDC_CLIENT_ID && !env.OIDC_CLIENT_SECRET) return null;
  const why = "company sign-in needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET together";
  const issuer = need(env, "OIDC_ISSUER", why);
  // Entra's shared addresses let in every company, and any of them can invent an email address.
  if (/^https:\/\/login\.microsoftonline\.com\/(common|organizations|consumers)\b/i.test(issuer))
    throw new ConfigError(
      "OIDC_ISSUER must name your own tenant: https://login.microsoftonline.com/<tenant id>/v2.0. " +
        "The shared addresses would let in every other company too.",
    );
  const domains = env.OIDC_DOMAINS?.split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  return {
    id: "company",
    label: env.OIDC_LABEL || env.OIDC_ORGANIZATION || "your company account",
    issuer,
    clientId: need(env, "OIDC_CLIENT_ID", why),
    clientSecret: need(env, "OIDC_CLIENT_SECRET", why),
    ...(domains?.length && { domains }),
    ...(env.OIDC_ORGANIZATION && { organization: env.OIDC_ORGANIZATION }),
  };
}

function choice<const T extends string>(env: Env, name: string, allowed: readonly [T, ...T[]]): T {
  const value = env[name]?.trim() || allowed[0];
  const found = allowed.find((option) => option === value);
  if (!found) throw new ConfigError(`${name} must be ${allowed.join(" or ")}, not "${value}".`);
  return found;
}

function need(env: Env, name: string, what: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`Set ${name} (${what}).`);
  return value;
}

function parseOrigin(text: string): URL {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.href !== `${url.origin}/`)
    throw new ConfigError(
      `APP_ORIGIN must be only a scheme and host, such as https://access.example.com, not "${text}".`,
    );
  return url;
}

function keyBytes(base64: string): number {
  try {
    return atob(base64).length;
  } catch {
    return 0;
  }
}
