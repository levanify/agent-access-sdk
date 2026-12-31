/** Reads and checks `Config` from environment variables. */
import { Result } from "effect";
import { decimals } from "./currency.ts";
import { SettingsWrong } from "./errors.ts";
import { isLocalHost } from "./network.ts";

export type Env = Record<string, string | undefined>;

const wrong = (message: string) => Result.fail(new SettingsWrong({ message }));

export const configOf = (env: Env, options: { production: boolean }) =>
  Result.gen(function* () {
    // Left in place it would look as if it still decided something.
    if (env.KIT_POLICY)
      return yield* wrong(
        "KIT_POLICY is not read any more. Keep a copy, remove it, and say who may use which product " +
          'with: agent-access permit. "From 0.2 to 0.3" in docs/self-hosting.md has every step.',
      );
    const app = yield* parseOrigin(
      yield* need(env, "APP_ORIGIN", "this server's address: https://access.example.com"),
    );
    if ((options.production || !isLocalHost(app.hostname)) && app.protocol !== "https:")
      return yield* wrong(`APP_ORIGIN must start with https:// in production, not ${app.origin}.`);

    const masterKey = yield* need(
      env,
      "MASTER_KEY",
      "32 random bytes in base64: openssl rand -base64 32",
    );
    if (keyBytes(masterKey) < 32)
      return yield* wrong(
        "MASTER_KEY must be at least 32 random bytes in base64. Make one with: openssl rand -base64 32",
      );
    const ownerKey = yield* need(
      env,
      "OWNER_KEY",
      "the key for the first sign-in: openssl rand -hex 24",
    );
    if (ownerKey.length < 24)
      return yield* wrong(
        "OWNER_KEY must be at least 24 characters, because its holder runs this server. " +
          "Make one with: openssl rand -hex 24",
      );

    const google = yield* readGoogle(env);
    const company = yield* readCompany(env);
    const providers = [google, company].filter((found) => found !== null);
    const signUp = yield* choice(env, "SIGN_UP", ["invited", "anyone"]);
    // Whoever runs that provider could otherwise sign in with the address of anybody here.
    if (company && !company.domains && (google || signUp === "anyone"))
      return yield* wrong(
        "Set OIDC_DOMAINS to the email domains of the company, such as contoso.com, because people " +
          "from elsewhere can sign in to this server too.",
      );
    if (signUp === "anyone" && !providers.length)
      return yield* wrong(
        "SIGN_UP=anyone needs a sign-in provider, because this server cannot check addresses itself. " +
          "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or OIDC_ISSUER and its two keys.",
      );
    const credits = (yield* choice(env, "CREDITS", ["off", "on"])) === "on";
    const payments = yield* readPayments(env);
    if (payments && !credits)
      return yield* wrong("Set CREDITS=on too, because without it nobody needs to buy credits.");
    return {
      appOrigin: app.origin,
      masterKey,
      ownerKey,
      signUp,
      credits,
      ...(payments && { payments }),
      providers,
    };
  });

const readPayments = (env: Env) =>
  Result.gen(function* () {
    if (!env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET && !env.CREDIT_PACKS) return null;
    const why = "payments need STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and CREDIT_PACKS together";
    return {
      secretKey: yield* need(env, "STRIPE_SECRET_KEY", why),
      webhookSecret: yield* need(env, "STRIPE_WEBHOOK_SECRET", why),
      packs: yield* Result.all((yield* need(env, "CREDIT_PACKS", why)).split(",").map(readPack)),
    };
  });

/** `1000 = 10.00 usd` */
const readPack = (text: string) =>
  Result.gen(function* () {
    const [, credits = "", whole = "", cents, code = ""] =
      /^\s*(\d{1,9})\s*=\s*(\d{1,7})(?:\.(\d{2}))?\s*([a-z]{3})\s*$/i.exec(text) ?? [];
    const currency = code.toLowerCase();
    const digits = currency ? decimals(currency) : null;
    const price = digits === 0 ? Number(whole) : Number(whole) * 100 + Number(cents ?? 0);
    if (!Number(credits) || !price || digits === null || (digits === 0 && cents))
      return yield* wrong(
        `CREDIT_PACKS must be like "1000 = 10.00 usd, 5000 = 45.00 usd", and "${text.trim()}" is not. ` +
          "Some currencies cannot be used.",
      );
    return { credits: Number(credits), price, currency };
  });

const readGoogle = (env: Env) =>
  Result.gen(function* () {
    if (!env.GOOGLE_CLIENT_ID && !env.GOOGLE_CLIENT_SECRET) return null;
    const why = "Google sign-in needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET together";
    return {
      id: "google",
      label: "Google",
      issuer: "https://accounts.google.com",
      clientId: yield* need(env, "GOOGLE_CLIENT_ID", why),
      clientSecret: yield* need(env, "GOOGLE_CLIENT_SECRET", why),
    };
  });

const readCompany = (env: Env) =>
  Result.gen(function* () {
    if (!env.OIDC_ISSUER && !env.OIDC_CLIENT_ID && !env.OIDC_CLIENT_SECRET) return null;
    const why = "company sign-in needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET together";
    const issuer = yield* need(env, "OIDC_ISSUER", why);
    // Entra's shared addresses let in every company, and any of them can invent an email address.
    if (/^https:\/\/login\.microsoftonline\.com\/(common|organizations|consumers)\b/i.test(issuer))
      return yield* wrong(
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
      clientId: yield* need(env, "OIDC_CLIENT_ID", why),
      clientSecret: yield* need(env, "OIDC_CLIENT_SECRET", why),
      ...(domains?.length && { domains }),
      ...(env.OIDC_ORGANIZATION && { organization: env.OIDC_ORGANIZATION }),
    };
  });

const choice = <const T extends string>(env: Env, name: string, allowed: readonly [T, ...T[]]) =>
  Result.gen(function* () {
    const value = env[name]?.trim() || allowed[0];
    const found = allowed.find((option) => option === value);
    if (!found) return yield* wrong(`${name} must be ${allowed.join(" or ")}, not "${value}".`);
    return found;
  });

const need = (env: Env, name: string, what: string) =>
  Result.gen(function* () {
    const value = env[name]?.trim();
    if (!value) return yield* wrong(`Set ${name} (${what}).`);
    return value;
  });

const parseOrigin = (text: string) =>
  Result.gen(function* () {
    const url = URL.canParse(text) ? new URL(text) : null;
    if (!url || !/^https?:$/.test(url.protocol) || url.href !== `${url.origin}/`)
      return yield* wrong(
        `APP_ORIGIN must be only a scheme and host, such as https://access.example.com, not "${text}".`,
      );
    return url;
  });

const keyBytes = (base64: string): number =>
  Result.getOrElse(
    Result.try(() => atob(base64).length),
    () => 0,
  );
