import { createHash, randomUUID } from "node:crypto";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
  type CryptoKey,
} from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  adminConsentUrl,
  ConsentIdentityError,
  pkcePair,
  readableSubscriptions,
  redeemCode,
  sha256Hex,
  signInUrl,
  verifyIdToken,
} from "@/server/azure-identity";

/**
 * F-155: the tenant of a consent connection comes only from a Microsoft ID token whose
 * signature, issuer, audience, lifetime and one-time nonce were validated. Tokens here are
 * signed with a locally generated key; no Microsoft endpoint is contacted.
 */

const CLIENT = "0f0f0f0f-1111-4222-8333-444444444444";
const TENANT = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
const OTHER = "cccccccc-1111-4222-8333-dddddddddddd";
const OID = "eeeeeeee-1111-4222-8333-ffffffffffff";
const NONCE = "TEST_ONLY_nonce_value";

let key: CryptoKey;
let otherKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;
const keysFor = vi.fn((_tid: string) => keys);

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

async function token(
  claims: JWTPayload = {},
  opts: { signer?: CryptoKey; tid?: string; expiresIn?: string; iat?: number } = {},
) {
  const tid = opts.tid ?? TENANT;
  // Explicit `iss`/`aud` claims (including undefined) take precedence over the defaults.
  return new SignJWT({
    tid,
    oid: OID,
    nonce: NONCE,
    iss: `https://login.microsoftonline.com/${tid}/v2.0`,
    aud: CLIENT,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "k1", typ: "JWT" })
    .setIssuedAt(opts.iat)
    .setExpirationTime(opts.expiresIn ?? "1h")
    .sign(opts.signer ?? key);
}

const verify = (jwt: string, nonce = NONCE) =>
  verifyIdToken(jwt, { clientId: CLIENT, nonceHash: sha256Hex(nonce), keys: keysFor });

async function rejects(p: Promise<unknown>, reason = "invalid_token") {
  await expect(p).rejects.toBeInstanceOf(ConsentIdentityError);
  await expect(p).rejects.toMatchObject({ reason });
}

describe("verifyIdToken", () => {
  it("returns the tenant and object ID of a valid token", async () => {
    await expect(verify(await token())).resolves.toEqual({ tenantId: TENANT, subject: OID });
    expect(keysFor).toHaveBeenLastCalledWith(TENANT);
  });

  it("rejects a token for another application (aud)", async () => {
    await rejects(verify(await token({ aud: randomUUID() })));
  });

  it("rejects a tid that does not match the issuer (tenant substitution)", async () => {
    const jwt = await new SignJWT({ tid: OTHER, oid: OID, nonce: NONCE })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://login.microsoftonline.com/${TENANT}/v2.0`)
      .setAudience(CLIENT)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);
    await rejects(verify(jwt));
  });

  it("rejects a v1 or foreign issuer", async () => {
    await rejects(verify(await token({ iss: `https://sts.windows.net/${TENANT}/` })));
    await rejects(verify(await token({ iss: "https://evil.example/v2.0" })));
  });

  it("rejects a different nonce (replayed or injected token)", async () => {
    await rejects(verify(await token(), "another nonce"));
    await rejects(verify(await token({ nonce: undefined })));
  });

  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const jwt = await new SignJWT({ tid: TENANT, oid: OID, nonce: NONCE })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://login.microsoftonline.com/${TENANT}/v2.0`)
      .setAudience(CLIENT)
      .setIssuedAt(past)
      .setExpirationTime(past + 600)
      .sign(key);
    await rejects(verify(jwt));
  });

  it("rejects a token signed with another key, unsigned or HMAC-signed", async () => {
    await rejects(verify(await token({}, { signer: otherKey })));
    const [h, p] = (await token()).split(".");
    const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    await rejects(verify(`${none}.${p}.`));
    const hs = await new SignJWT({ tid: TENANT, oid: OID, nonce: NONCE })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(`https://login.microsoftonline.com/${TENANT}/v2.0`)
      .setAudience(CLIENT)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("TEST_ONLY_shared_secret_32_bytes_long!!"));
    await rejects(verify(hs));
    // A tampered payload breaks the signature.
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), tid: OTHER }),
    ).toString("base64url");
    await rejects(verify(`${h}.${forged}.${(await token()).split(".")[2]}`));
  });

  it("rejects personal Microsoft accounts and malformed tokens", async () => {
    await rejects(
      verify(await token({}, { tid: "9188040d-6c67-4c5b-b112-36a304b66dad" })),
      "personal_account",
    );
    await rejects(verify(await token({ oid: undefined })));
    await rejects(verify(await token({}, { tid: "not-a-guid" })));
    await rejects(verify("not a jwt"));
  });
});

describe("authorization URLs", () => {
  it("signs in with the authorization-code flow, PKCE S256, nonce and state", () => {
    const { verifier, challenge } = pkcePair();
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const url = new URL(
      signInUrl({
        clientId: CLIENT,
        redirectUri: "http://localhost:3000/api/azure/consent/signin",
        state: "s".repeat(43),
        nonce: "n".repeat(43),
        codeChallenge: challenge,
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      nonce: "n".repeat(43),
      state: "s".repeat(43),
      scope: "openid https://management.azure.com/user_impersonation",
    });
  });

  it("requests admin consent in the verified tenant only", () => {
    const url = new URL(
      adminConsentUrl({ tenantId: TENANT, clientId: CLIENT, redirectUri: "x", state: "s" }),
    );
    expect(url.pathname).toBe(`/${TENANT}/v2.0/adminconsent`);
    expect(() =>
      adminConsentUrl({
        tenantId: "organizations",
        clientId: CLIENT,
        redirectUri: "x",
        state: "s",
      }),
    ).toThrow(ConsentIdentityError);
  });
});

describe("redeemCode", () => {
  const input = {
    code: "TEST_ONLY_code",
    codeVerifier: "v".repeat(43),
    clientId: CLIENT,
    clientSecret: "TEST_ONLY_secret",
    redirectUri: "http://localhost:3000/api/azure/consent/signin",
  };

  it("redeems the code server-side with the PKCE verifier", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id_token: "i", access_token: "a" })),
    );
    await expect(redeemCode(input, fetchImpl as unknown as typeof fetch)).resolves.toEqual({
      idToken: "i",
      accessToken: "a",
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://login.microsoftonline.com/organizations/oauth2/v2.0/token");
    const body = new URLSearchParams(String(init.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code_verifier")).toBe(input.codeVerifier);
  });

  it("reports a reason only, never the provider message", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ error_description: "TEST_ONLY_CANARY" }), { status: 400 });
    const err = await redeemCode(input, fetchImpl as typeof fetch).catch((e: Error) => e);
    expect(err).toMatchObject({ reason: "redeem_failed" });
    expect(String((err as Error).message)).not.toContain("CANARY");
    const down = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(redeemCode(input, down as typeof fetch)).rejects.toMatchObject({
      reason: "unreachable",
    });
  });
});

describe("readableSubscriptions", () => {
  const arm = (body: unknown, status = 200) =>
    (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

  it("keeps only subscriptions of the verified tenant", async () => {
    const subs = await readableSubscriptions(
      "TEST_ONLY_token",
      TENANT,
      arm({
        value: [
          { subscriptionId: "S1", displayName: "a", state: "Enabled", tenantId: TENANT },
          { subscriptionId: "s2", displayName: "b", state: "Enabled", tenantId: OTHER },
          { subscriptionId: "s3", displayName: "c", state: "Enabled" },
        ],
      }),
    );
    expect(subs).toEqual(["s1"]);
  });

  it("fails with no_access when the user can read nothing there", async () => {
    await expect(readableSubscriptions("t", TENANT, arm({ value: [] }))).rejects.toMatchObject({
      reason: "no_access",
    });
    await expect(
      readableSubscriptions("t", TENANT, arm({ error: { code: "AuthorizationFailed" } }, 403)),
    ).rejects.toMatchObject({ reason: "no_access" });
  });
});
