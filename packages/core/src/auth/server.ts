/**
 * better-auth, set up twice over the same tables and with the same secret. Projects need identity
 * tokens that anybody can check, and agents need tokens that we can take back, and one instance can
 * only do one of them.
 *
 * Its routes are not served directly: `index.ts` forwards the few we want. It reads the clock itself,
 * so its rows are compared with `Date.now()` and not `ports.now()`.
 */

import { type OAuthOptions, oauthProvider } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { betterAuth } from "better-auth/minimal";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { jwt } from "better-auth/plugins/jwt";
import { z } from "zod";
import { isLocalHost } from "../config.ts";
import { joinThroughProvider } from "../directory/organizations.ts";
import { personByEmail, takeBack } from "../directory/people.ts";
import { hashToken } from "../ids.ts";
import type { Config, Context, Provider } from "../ports.ts";
import { ask } from "../promises.ts";
import { sqlAdapter } from "./adapter.ts";
import { metadataDocuments } from "./clients.ts";

const DAY = 24 * 60 * 60;
export const AGENT_SCOPES = ["read", "write", "publish", "offline_access"] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

/** Keeps the key that signs cookies apart from any other use of the master key. */
export const authSecret = (config: Config) => hashToken(`agent-access auth\n${config.masterKey}`);

/** Signs someone in once our own code has decided who they are. Not reachable over HTTP. */
const portalSession = {
  id: "portal-session",
  endpoints: {
    startSession: createAuthEndpoint.serverOnly(
      { method: "POST", body: z.object({ userId: z.string() }) },
      async (ctx) => {
        const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId);
        if (!user) throw new APIError("NOT_FOUND");
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({});
      },
    ),
  },
};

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

/** `mayJoin`: whether a stranger with this address may have an account when sign-up is not open. */
function options(
  ctx: Context,
  secret: string,
  mayJoin: (email: string) => Promise<boolean>,
): BetterAuthOptions {
  const { ports, config } = ctx;
  const https = config.appOrigin.startsWith("https://");
  const providerOf = (id: string | undefined) => config.providers.find((p) => p.id === id);
  return {
    baseURL: config.appOrigin,
    basePath: "/",
    secret,
    database: sqlAdapter(ports.db),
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
      // Runs at every sign-in through a provider, before anything is stored.
      validateUserInfo: async ({ user, source }) => {
        const provider = providerOf(source.oauth?.providerId);
        const email = user.email?.toLowerCase() ?? "";
        if (!provider) return { error: "invalid_client" };
        // Sharing goes by email address, so an address nobody checked is no identity.
        if (!user.emailVerified) return { error: "email_not_verified" };
        if (provider.domains && !provider.domains.includes(domainOf(email)))
          return { error: "domain_not_allowed" };
        if (source.action === "create-user") {
          const open =
            config.signUp === "anyone" || provider.organization || (await mayJoin(email));
          return open ? undefined : { error: "not_invited" };
        }
        if (source.action === "link-account") {
          const existing = await ask(ctx, personByEmail(email));
          if (existing && !existing.confirmed) await ask(ctx, takeBack(existing.id));
        }
        return undefined;
      },
    },
    databaseHooks: {
      account: {
        create: {
          // We only wanted to know who it is. Do not keep keys to the provider.
          before: async (account) => ({
            data: { ...account, accessToken: null, refreshToken: null, idToken: null },
          }),
          // Only the first time, so that whoever is taken out of the organization stays out.
          after: async (account) => {
            const provider = providerOf(account.providerId);
            if (provider?.organization)
              await ask(
                ctx,
                joinThroughProvider(
                  { id: provider.id, organization: provider.organization },
                  { id: account.userId, subject: account.accountId },
                ),
              );
          },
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
      backgroundTasks: { handler: (work) => ports.defer(work) },
    },
  };
}

const shared = {
  loginPage: "/signin",
  consentPage: "/oauth2/consent",
  storeTokens: { hash: hashToken },
} satisfies Partial<OAuthOptions<string[]>>;

/** Sessions, and the OAuth 2.1 server for agents: opaque tokens, looked up on every use. */
export function agentServer(
  ctx: Context,
  secret: string,
  mayJoin: (email: string) => Promise<boolean>,
) {
  return betterAuth({
    ...options(ctx, secret, mayJoin),
    plugins: [
      portalSession,
      oauthProvider({
        ...shared,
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
        extensions: [{ clientDiscovery: metadataDocuments(ctx.ports) }],
      }),
    ],
  });
}
export type AgentServer = ReturnType<typeof agentServer>;

/** The OpenID Connect provider for projects. */
export function projectServer(ctx: Context, secret: string) {
  return betterAuth({
    ...options(ctx, secret, async () => false),
    plugins: [
      // RS256 is the one algorithm that every OpenID Connect library has to know.
      jwt({ jwks: { keyPairConfig: { alg: "RS256" } }, disableSettingJwtHeader: true }),
      oauthProvider({
        ...shared,
        storeClientSecret: { hash: hashToken },
        // The operator's form takes plain http only for this computer too.
        allowInsecureRedirectUri: (url) => isLocalHost(url.hostname),
        scopes: ["openid", "profile", "email"],
        grantTypes: ["authorization_code"],
        // Libraries differ in whether they also ask `/oauth2/userinfo`, so it is all in the token.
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
export function providerServer(
  ctx: Context,
  secret: string,
  mayJoin: (email: string) => Promise<boolean>,
) {
  return betterAuth({
    ...options(ctx, secret, mayJoin),
    plugins: [signInWith(ctx.config.providers)],
  });
}
export type ProviderServer = ReturnType<typeof providerServer>;
