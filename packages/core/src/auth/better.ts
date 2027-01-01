/**
 * better-auth, set up twice over the same tables and with the same secret. Projects need identity
 * tokens that anybody can check, and agents need tokens that we can take back, and one instance can
 * only do one of them.
 *
 * Its routes are not served directly: `index.ts` forwards the few we want. It reads the clock itself,
 * so its rows are compared with the real clock and not with that of the host.
 *
 * better-auth works with promises. What it calls of ours is run by the `run` that it is given.
 */

import { type OAuthOptions, oauthProvider } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { betterAuth } from "better-auth/minimal";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { jwt } from "better-auth/plugins/jwt";
import { Effect, Schema } from "effect";
import { toldSignOut } from "../directory/identity.ts";
import { joinThroughProvider } from "../directory/organizations.ts";
import { personByEmail, personOfSession, takeBack } from "../directory/people.ts";
import { AGENT_SCOPES } from "../directory/types.ts";
import { SignInFailed } from "../errors.ts";
import type { Host } from "../host.ts";
import { isLocalHost } from "../network.ts";
import type { Config, Ports, Provider } from "../ports.ts";
import { hashToken } from "../tokens.ts";
import { sqlAdapter } from "./adapter.ts";
import { metadataDocuments } from "./clients.ts";

const DAY = 24 * 60 * 60;

/** Runs what better-auth calls of ours. A refusal comes out of it as it was: see `asked`. */
export type Run = <A, E>(work: Effect.Effect<A, E, Host>) => Promise<A>;
/** What the servers are made of. */
export interface Parts {
  config: Config;
  secret: string;
  outbound: Ports["outbound"];
  defer: Ports["defer"];
  run: Run;
  /** Whether a stranger with this address may have an account when sign-up is not open. */
  mayJoin: (email: string) => Promise<boolean>;
}

/** Keeps the key that signs cookies apart from any other use of the master key. */
export const authSecret = (config: Config) => hashToken(`agent-access auth\n${config.masterKey}`);

/** What better-auth does for us inside of one of its own endpoints. */
const inside = <A>(work: () => Promise<A>) =>
  // Some of its functions give no promise, whatever their types say.
  Effect.tryPromise({
    try: () => Promise.resolve(work()),
    catch: (cause) => new SignInFailed({ cause }),
  });

/** Signs someone in once our own code has decided who they are. Not reachable over HTTP. */
const portalSession = (run: Run) => ({
  id: "portal-session",
  endpoints: {
    startSession: createAuthEndpoint.serverOnly(
      {
        method: "POST",
        body: Schema.toStandardSchemaV1(Schema.Struct({ userId: Schema.String })),
      },
      (ctx) =>
        run(
          Effect.gen(function* () {
            const { internalAdapter } = ctx.context;
            const user = yield* inside(() => internalAdapter.findUserById(ctx.body.userId));
            if (!user) return yield* new SignInFailed({ cause: new APIError("NOT_FOUND") });
            const session = yield* inside(() => internalAdapter.createSession(user.id));
            yield* inside(() => setSessionCookie(ctx, { session, user }));
            return yield* inside(() => ctx.json({}));
          }),
        ),
    ),
  },
});

const isTrue = (claim: unknown) =>
  claim === true || claim === "true" || claim === 1 || claim === "1";
const domainOf = (email: unknown) =>
  typeof email === "string" ? (email.split("@").at(-1)?.toLowerCase() ?? "") : "";

/** PKCE, state, nonce and the ID token's signature, issuer and audience are checked by the plugin. */
const signInWith = (providers: Provider[]) =>
  genericOAuth({
    config: providers.map((provider) => ({
      providerId: provider.id,
      discoveryUrl: `${provider.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      scopes: ["openid", "email", "profile"],
      requireIdTokenVerification: true,
      mapProfileToUser: (profile) => {
        // Entra ID has no `email_verified`; `xms_edov` is its optional claim for the same thing.
        const said = [profile.email_verified, profile.xms_edov].filter((claim) => claim != null);
        return {
          name: profile.name || profile.email || "",
          // The domains in the settings speak only for a provider that says nothing itself.
          emailVerified: said.length
            ? said.some(isTrue)
            : (provider.domains?.includes(domainOf(profile.email)) ?? false),
        };
      },
    })),
  });

function options({ config, secret, defer, run, mayJoin }: Parts): BetterAuthOptions {
  const https = config.appOrigin.startsWith("https://");
  const providerOf = (id: string | undefined) => config.providers.find((p) => p.id === id);
  /** Asked at every sign-in through a provider, before anything is stored. */
  const whyNot = Effect.fnUntraced(function* (
    user: { email?: string | null | undefined; emailVerified?: boolean | undefined },
    source: { action: string; oauth?: { providerId: string } | undefined },
  ) {
    const provider = providerOf(source.oauth?.providerId);
    const email = user.email?.toLowerCase() ?? "";
    if (!provider) return "invalid_client";
    // Sharing goes by email address, so an address nobody checked is no identity.
    if (!user.emailVerified) return "email_not_verified";
    if (provider.domains && !provider.domains.includes(domainOf(email)))
      return "domain_not_allowed";
    if (source.action === "create-user") {
      const open =
        config.signUp === "anyone" ||
        provider.organization ||
        (yield* inside(() => mayJoin(email)));
      return open ? undefined : "not_invited";
    }
    if (source.action === "link-account") {
      const existing = yield* personByEmail(email);
      if (existing && !existing.confirmed) yield* takeBack(existing.id);
    }
    return undefined;
  });
  /** Only the first time, so that whoever is taken out of the organization stays out. */
  const joined = (account: { providerId: string; userId: string; accountId: string }) => {
    const provider = providerOf(account.providerId);
    return provider?.organization
      ? joinThroughProvider(
          { id: provider.id, organization: provider.organization },
          { id: account.userId, subject: account.accountId },
        )
      : Effect.void;
  };
  return {
    baseURL: config.appOrigin,
    basePath: "/",
    secret,
    database: sqlAdapter(run),
    trustedOrigins: [config.appOrigin],
    telemetry: { enabled: false },
    logger: { level: "error" },
    rateLimit: { enabled: false },
    onAPIError: { errorURL: `${config.appOrigin}/signin/error` },
    session: { expiresIn: 30 * DAY, disableSessionRefresh: true },
    account: {
      storeStateStrategy: "cookie",
      updateAccountOnSignIn: false,
      // `validateUserInfo` takes such an account away from whoever claimed the address first.
      accountLinking: { requireLocalEmailVerified: false },
    },
    user: {
      validateUserInfo: ({ user, source }) =>
        run(Effect.map(whyNot(user, source), (error) => (error ? { error } : undefined))),
    },
    databaseHooks: {
      account: {
        create: {
          // We only wanted to know who it is. Do not keep keys to the provider.
          before: (account) =>
            run(
              Effect.succeed({
                data: { ...account, accessToken: null, refreshToken: null, idToken: null },
              }),
            ),
          after: (account) => run(joined(account)),
        },
      },
    },
    advanced: {
      cookiePrefix: "agent_access",
      useSecureCookies: false, // would add `__Secure-`; ours get the stricter prefix
      defaultCookieAttributes: { secure: https },
      cookies: {
        // Without this prefix a page on a sibling domain could plant the cookie, and finish its
        // author's own sign-in in someone else's browser.
        oauth_state: { name: `${https ? "__Host-" : ""}agent_access_oauth_state` },
        session_token: { name: `${https ? "__Host-" : ""}agent_access_session` },
      },
      ipAddress: { disableIpTracking: true },
      backgroundTasks: { handler: (work) => defer(work) },
    },
  };
}

const shared = (run: Run) =>
  ({
    loginPage: "/signin",
    consentPage: "/oauth2/consent",
    storeTokens: { hash: (token) => run(hashToken(token)) },
  }) satisfies Partial<OAuthOptions<string[]>>;

/** Sessions, and the OAuth 2.1 server for agents: opaque tokens, looked up on every use. */
export function agentServer(parts: Parts) {
  return betterAuth({
    ...options(parts),
    plugins: [
      portalSession(parts.run),
      oauthProvider({
        ...shared(parts.run),
        scopes: [...AGENT_SCOPES],
        grantTypes: ["authorization_code", "refresh_token"],
        // Every client may ask for every project. The person decides.
        enforcePerClientResources: false,
        disableJwtPlugin: true,
        accessTokenExpiresIn: 60 * 60,
        refreshTokenExpiresIn: 30 * DAY,
        // A client whose connection drops during a refresh asks again with the old token. Within
        // this time it gets the same answer; after it, the whole family is revoked.
        refreshTokenReuseInterval: 30,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        extensions: [{ clientDiscovery: metadataDocuments(parts) }],
      }),
    ],
  });
}
export type AgentServer = ReturnType<typeof agentServer>;

/** The OpenID Connect provider for projects. */
export function projectServer(parts: Omit<Parts, "mayJoin">) {
  return betterAuth({
    ...options({ ...parts, mayJoin: () => parts.run(Effect.succeed(false)) }),
    plugins: [
      // RS256 is the one algorithm that every OpenID Connect library has to know.
      jwt({ jwks: { keyPairConfig: { alg: "RS256" } }, disableSettingJwtHeader: true }),
      oauthProvider({
        ...shared(parts.run),
        storeClientSecret: { hash: (secret) => parts.run(hashToken(secret)) },
        // The operator's form takes plain http only for this computer too.
        allowInsecureRedirectUri: (url) => isLocalHost(url.hostname),
        scopes: ["openid", "profile", "email"],
        grantTypes: ["authorization_code"],
        // Libraries differ in whether they also ask `/oauth2/userinfo`, so it is all in the token.
        // Which sign-out the product's session is after, asked together with whether the session here
        // still is. The product asks for the identity later, and that may already be after another.
        extensions: [
          {
            claims: {
              idToken: ({ sessionId }) =>
                parts.run(
                  Effect.gen(function* () {
                    const person = yield* personOfSession(sessionId ?? "");
                    if (!person)
                      return yield* new SignInFailed({ cause: new APIError("BAD_REQUEST") });
                    return { signed_out_at: yield* toldSignOut(person.signedOutAt) };
                  }),
                ),
            },
          },
        ],
        customIdTokenClaims: ({ user }) => ({
          name: user.name,
          email: user.email,
          email_verified: user.emailVerified,
        }),
        accessTokenExpiresIn: 10 * 60,
      }),
    ],
  });
}
export type ProjectServer = ReturnType<typeof projectServer>;

/** Fetches each provider's configuration when it starts, so only the sign-in routes use it. */
export function providerServer(parts: Parts) {
  return betterAuth({
    ...options(parts),
    plugins: [signInWith(parts.config.providers)],
  });
}
export type ProviderServer = ReturnType<typeof providerServer>;
