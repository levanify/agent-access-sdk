/** A pretend Google or Entra ID that signs in whoever it is told to. */
import { type Browser, base64url, challengeFor, location } from "./support.ts";

// One for all tests, because better-auth keeps a provider's keys for a while.
const keyPair = crypto.subtle.generateKey(
  {
    ...{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, hash: "SHA-256" },
    publicExponent: new Uint8Array([1, 0, 1]),
  },
  true,
  ["sign", "verify"],
) as Promise<CryptoKeyPair>;

/** Replaces `fetch`, which is how better-auth reaches a provider. */
export async function pretendProvider(issuer: string, clientId: string) {
  const keys = await keyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k", alg: "RS256" };
  let asked = new URLSearchParams();
  let claims: Record<string, unknown> = {};
  const part = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

  async function answer(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const path = request.url.slice(issuer.length);
    if (path === "/.well-known/openid-configuration")
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      });
    if (path === "/jwks") return Response.json({ keys: [jwk] });
    if (path !== "/token") throw new Error(`Unexpected request to ${request.url}`);
    const form = new URLSearchParams(await request.text());
    if ((await challengeFor(form.get("code_verifier") ?? "")) !== asked.get("code_challenge"))
      return new Response(null, { status: 400 });
    const now = Math.floor(Date.now() / 1000);
    const signed = `${part({ alg: "RS256", kid: "k" })}.${part({
      ...{ iss: issuer, aud: clientId, iat: now, exp: now + 300, nonce: asked.get("nonce") },
      ...claims,
    })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(signed),
    );
    return Response.json({
      ...{ access_token: "provider-token", token_type: "Bearer", expires_in: 300 },
      id_token: `${signed}.${base64url(signature)}`,
    });
  }

  return {
    answer,
    /** Signs this person in and returns where the browser is sent. */
    async signIn(browser: Browser, id: string, person: Record<string, unknown>, to = "/") {
      claims = person;
      const start = await browser.send(`/signin/with/${id}?return=${encodeURIComponent(to)}`);
      asked = new URL(location(start)).searchParams;
      const state = encodeURIComponent(asked.get("state") ?? "");
      return location(await browser.send(`/callback/${id}?code=c&state=${state}`));
    },
  };
}
