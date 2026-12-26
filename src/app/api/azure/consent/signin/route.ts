import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { getLiveSession } from "@/server/live-session";
import { mfaPath } from "@/server/mfa";
import {
  CONSENT_COOKIE,
  consentCookieOptions,
  parseConsentCookie,
  sameState,
  thenSuffix,
  type ConsentState,
} from "@/server/azure-consent";
import {
  adminConsentUrl,
  ConsentIdentityError,
  randomToken,
  readableSubscriptions,
  redeemCode,
  sha256Hex,
  verifyIdToken,
} from "@/server/azure-identity";

/**
 * F-155, step 2: return leg of the Microsoft sign-in (authorization code + PKCE). Verifies
 * the one-time state against this browser and the server-side transaction of the same
 * CloudLedger user, redeems the code server-side, validates the ID token and reads the
 * subscriptions the signed-in Microsoft user can read in the token's tenant. Only then is the
 * tenant recorded (from the token, never from a query parameter) and the browser sent to
 * admin consent for exactly that tenant.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const saved = parseConsentCookie(jar.get(CONSENT_COOKIE)?.value);
  jar.delete({ name: CONSENT_COOKIE, path: "/api/azure/consent" });
  const then = thenSuffix(saved);
  const to = (path: string) => NextResponse.redirect(new URL(path, appUrl()));

  if (!saved?.verifier || !sameState(saved.state, params.get("state")))
    return to(`/app/connections/new?consent=invalid${then}`);

  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user || user.id !== saved.userId) return to("/login?next=/app/connections");
  // The secret-key calls below act for this user: confirm with the database that the session
  // is still live and aal2 (A06-001; a token alone may outlive a sign-out). Every secret-key
  // call below re-checks this session atomically, and only the session that started the
  // transaction can continue it.
  const live = await getLiveSession(supabase);
  if (!live) return to("/login?next=/app/connections");
  if (live.aal !== "aal2") return to(mfaPath("/app/connections/new?type=azure"));

  const admin = createAdminClient();
  const stateHash = sha256Hex(saved.state);
  const { data: tx } = await admin
    .rpc("azure_consent_lookup", {
      p_state_hash: stateHash,
      p_actor: user.id,
      p_session_id: live.sessionId,
    })
    .maybeSingle();
  if (!tx || tx.phase !== "sign_in") return to(`/app/connections/new?consent=invalid${then}`);
  // Only reached with this user's own live transaction, so discarding cannot hit anyone else's.
  const discard = () => supabase.from("cloud_connections").delete().eq("id", tx.connection_id);

  const code = params.get("code");
  if (params.get("error") || !code) {
    await discard();
    return to(`/app/connections/new?consent=denied${then}`);
  }
  const env = serverEnv();
  if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET) {
    await discard();
    return to(`/app/connections/new?consent=unconfigured${then}`);
  }

  let tenantId: string;
  let subject: string;
  let subscriptions: string[];
  try {
    const tokens = await redeemCode({
      code,
      codeVerifier: saved.verifier,
      clientId: env.AZURE_MULTITENANT_CLIENT_ID,
      clientSecret: env.AZURE_MULTITENANT_CLIENT_SECRET,
      redirectUri: `${appUrl()}/api/azure/consent/signin`,
    });
    ({ tenantId, subject } = await verifyIdToken(tokens.idToken, {
      clientId: env.AZURE_MULTITENANT_CLIENT_ID,
      nonceHash: tx.nonce_hash,
    }));
    subscriptions = await readableSubscriptions(tokens.accessToken, tenantId);
  } catch (e) {
    await discard();
    const reason = e instanceof ConsentIdentityError ? e.reason : "invalid_token";
    return to(
      `/app/connections/new?consent=${
        reason === "no_access" || reason === "personal_account" ? reason : "unverified"
      }${then}`,
    );
  }

  const next = randomToken();
  const { error } = await admin.rpc("azure_consent_verified", {
    p_state_hash: stateHash,
    p_actor: user.id,
    p_tenant_id: tenantId,
    p_subject: subject,
    p_subscription_ids: subscriptions,
    p_next_state_hash: sha256Hex(next),
    p_session_id: live.sessionId,
  });
  // 22023: already used by a concurrent request — leave the connection to that request.
  if (error) {
    if (error.code !== "22023") await discard();
    return to(`/app/connections/new?consent=invalid${then}`);
  }
  jar.set(
    CONSENT_COOKIE,
    JSON.stringify({
      state: next,
      userId: user.id,
      ...(saved.then ? { then: saved.then } : {}),
    } satisfies ConsentState),
    consentCookieOptions,
  );
  return NextResponse.redirect(
    adminConsentUrl({
      tenantId,
      clientId: env.AZURE_MULTITENANT_CLIENT_ID,
      redirectUri: `${appUrl()}/api/azure/consent/callback`,
      state: next,
    }),
  );
}
