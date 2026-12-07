import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createRemoteJWKSet,
  decodeJwt,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTPayload,
} from "jose";
import { AzureReadClient } from "@/lib/cloud/providers/azure/client";
import { AzureApiError, ArmTransport } from "@/lib/cloud/providers/azure/transport";

/**
 * Verifies WHO approves a multi-tenant consent connection (F-155). The tenant bound to a
 * connection comes from a Microsoft ID token the server redeemed itself (authorization-code
 * flow with PKCE, confidential client) and validated, never from a browser-supplied value.
 *
 * Microsoft references (checked 2026-12-07):
 * - Authorization code flow, PKCE "recommended for all application types":
 *   https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
 * - ID token claims (`tid`, `iss`, `aud`, `nonce`, `oid`):
 *   https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference
 * - The admin-consent `tenant` response value can be altered by bad actors:
 *   https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent
 * - OIDC metadata and signing keys (`/discovery/v2.0/keys`):
 *   https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc
 *
 * The only requests made are the token redemption (identity endpoint) and the user's own
 * read-only `GET /subscriptions`; nothing in the customer's tenant is changed.
 */

export const ENTRA_AUTHORITY = "https://login.microsoftonline.com";
const ARM_DELEGATED_SCOPE = "https://management.azure.com/user_impersonation";
/** Tenant of personal Microsoft accounts (id-token-claims-reference); never a customer tenant. */
const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type IdentityFailure =
  "redeem_failed" | "invalid_token" | "personal_account" | "no_access" | "unreachable";

/** Failures carry a reason only; provider messages and token contents are never kept. */
export class ConsentIdentityError extends Error {
  constructor(readonly reason: IdentityFailure) {
    super(`Consent identity verification failed (${reason})`);
    this.name = "ConsentIdentityError";
  }
}

export const randomToken = () => randomBytes(32).toString("base64url");
export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

export function pkcePair() {
  const verifier = randomToken();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function isGuid(value: string | null | undefined): value is string {
  return typeof value === "string" && GUID.test(value);
}

/** Step 2 request: a work or school account signs in (authorization code + PKCE + nonce). */
export function signInUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const url = new URL(`${ENTRA_AUTHORITY}/organizations/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", `openid ${ARM_DELEGATED_SCOPE}`);
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

/** Step 3 request: admin consent in the VERIFIED tenant (never `organizations`/`common`). */
export function adminConsentUrl(input: {
  tenantId: string;
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  if (!isGuid(input.tenantId)) throw new ConsentIdentityError("invalid_token");
  const url = new URL(`${ENTRA_AUTHORITY}/${input.tenantId.toLowerCase()}/v2.0/adminconsent`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("scope", "https://management.azure.com/.default");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url.toString();
}

export interface RedeemedTokens {
  idToken: string;
  accessToken: string;
}

/** Redeems the authorization code server-side (confidential client + PKCE verifier). */
export async function redeemCode(
  input: {
    code: string;
    codeVerifier: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RedeemedTokens> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
    scope: `openid ${ARM_DELEGATED_SCOPE}`,
  });
  let res: Response;
  try {
    res = await fetchImpl(`${ENTRA_AUTHORITY}/organizations/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ConsentIdentityError("unreachable");
  }
  if (!res.ok) throw new ConsentIdentityError("redeem_failed");
  const json = (await res.json().catch(() => null)) as {
    id_token?: unknown;
    access_token?: unknown;
  } | null;
  if (typeof json?.id_token !== "string" || typeof json.access_token !== "string")
    throw new ConsentIdentityError("redeem_failed");
  return { idToken: json.id_token, accessToken: json.access_token };
}

const remoteKeys = new Map<string, JWTVerifyGetKey>();
/** Microsoft's published signing keys for a tenant (cached; jose refreshes on unknown `kid`). */
export function entraSigningKeys(tenantId: string): JWTVerifyGetKey {
  let keys = remoteKeys.get(tenantId);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${ENTRA_AUTHORITY}/${tenantId}/discovery/v2.0/keys`));
    remoteKeys.set(tenantId, keys);
  }
  return keys;
}

export interface VerifiedIdentity {
  tenantId: string;
  /** `oid`: the user's immutable object ID in that tenant. */
  subject: string;
}

/**
 * Validates an ID token: RS256 signature from Microsoft's keys for the token's tenant, issuer
 * `https://login.microsoftonline.com/{tid}/v2.0`, audience = this application, lifetime
 * (`exp`/`nbf`, 60 s skew) and the one-time nonce (compared by hash). Personal Microsoft
 * accounts are refused. The tenant is read from the token only after these checks.
 */
export async function verifyIdToken(
  idToken: string,
  input: { clientId: string; nonceHash: string; keys?: (tenantId: string) => JWTVerifyGetKey },
): Promise<VerifiedIdentity> {
  let claimed: JWTPayload;
  try {
    claimed = decodeJwt(idToken);
  } catch {
    throw new ConsentIdentityError("invalid_token");
  }
  const tid = typeof claimed.tid === "string" ? claimed.tid.toLowerCase() : null;
  if (!isGuid(tid)) throw new ConsentIdentityError("invalid_token");
  if (tid === CONSUMER_TENANT) throw new ConsentIdentityError("personal_account");

  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(idToken, (input.keys ?? entraSigningKeys)(tid), {
      algorithms: ["RS256"],
      issuer: `${ENTRA_AUTHORITY}/${tid}/v2.0`,
      audience: input.clientId,
      clockTolerance: 60,
      requiredClaims: ["exp", "iat", "nonce", "oid", "tid"],
    }));
  } catch {
    throw new ConsentIdentityError("invalid_token");
  }
  if (String(payload.tid).toLowerCase() !== tid) throw new ConsentIdentityError("invalid_token");
  const nonce = typeof payload.nonce === "string" ? sha256Hex(payload.nonce) : "";
  const expected = Buffer.from(input.nonceHash.toLowerCase());
  if (nonce.length !== expected.length || !timingSafeEqual(Buffer.from(nonce), expected))
    throw new ConsentIdentityError("invalid_token");
  if (!isGuid(payload.oid as string)) throw new ConsentIdentityError("invalid_token");
  return { tenantId: tid, subject: String(payload.oid).toLowerCase() };
}

/**
 * The subscriptions of `tenantId` that the signed-in user can read, using the user's own
 * delegated Azure Resource Manager token (read-only `GET /subscriptions`). The token is used
 * for this one call and never stored.
 */
export async function readableSubscriptions(
  accessToken: string,
  tenantId: string,
  fetchImpl?: typeof fetch,
): Promise<string[]> {
  const reader = new AzureReadClient(
    new ArmTransport(async () => accessToken, {
      maxRetries: 1,
      timeoutMs: 20_000,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }),
  );
  let subs;
  try {
    subs = await reader.listSubscriptions();
  } catch (e) {
    // An HTTP answer (401/403/...) means this user may not read subscriptions there.
    throw new ConsentIdentityError(
      e instanceof AzureApiError && e.status !== 0 ? "no_access" : "unreachable",
    );
  }
  const ids = subs
    .filter((s) => s.tenantId?.toLowerCase() === tenantId.toLowerCase())
    .map((s) => s.subscriptionId.toLowerCase());
  if (ids.length === 0) throw new ConsentIdentityError("no_access");
  return [...new Set(ids)];
}
