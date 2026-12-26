import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { getLiveSession } from "@/server/live-session";
import { mfaPath } from "@/server/mfa";
import { checkAzureAccess } from "@/server/azure-access";
import { afterAzureCheck, recordConnectionCheck } from "@/server/connection-check";
import { CONSENT_COOKIE, parseConsentCookie, sameState, thenSuffix } from "@/server/azure-consent";
import { sha256Hex } from "@/server/azure-identity";

/**
 * F-155, step 3: return leg of Microsoft Entra admin consent. The `tenant` and
 * `admin_consent` query values are unsigned and are NOT trusted (Microsoft: the tenant value
 * "can be updated and sent by bad actors"). The tenant comes from the server-side transaction,
 * where step 2 stored it from a validated ID token; a different `tenant` value is rejected.
 * Binding consumes the transaction (one use), re-checks connections.manage, and requires that
 * every subscription the shared application can read was readable by the verifying user.
 * Only fixed, same-origin redirects are issued.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const saved = parseConsentCookie(jar.get(CONSENT_COOKIE)?.value);
  jar.delete({ name: CONSENT_COOKIE, path: "/api/azure/consent" });
  const then = thenSuffix(saved);
  const to = (path: string) => NextResponse.redirect(new URL(path, appUrl()));

  if (!saved || saved.verifier || !sameState(saved.state, params.get("state")))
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
  if (!tx || tx.phase !== "consent" || !tx.tenant_id)
    return to(`/app/connections/new?consent=invalid${then}`);
  const tenant = tx.tenant_id;
  const discard = () => supabase.from("cloud_connections").delete().eq("id", tx.connection_id);

  const returned = params.get("tenant");
  if (returned && returned.toLowerCase() !== tenant) {
    // A substituted tenant: never bound, nothing is checked or synchronized.
    await discard();
    return to(`/app/connections/new?consent=invalid${then}`);
  }
  if (params.get("error") || params.get("admin_consent") !== "True") {
    await discard();
    return to(`/app/connections/new?consent=denied${then}`);
  }

  const env = serverEnv();
  if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET) {
    await discard();
    return to(`/app/connections/new?consent=unconfigured${then}`);
  }

  const access = await checkAzureAccess(
    {
      tenantId: tenant,
      clientId: env.AZURE_MULTITENANT_CLIENT_ID,
      clientSecret: env.AZURE_MULTITENANT_CLIENT_SECRET,
    },
    { probe: true },
  );
  const ready = access.ok && access.subscriptions.length > 0;
  // One transaction: consumes the consent transaction, re-checks that this user may still
  // manage the connection, binds the verified tenant and records the audit event.
  const { data: bound, error } = await admin
    .rpc("complete_consent_connection", {
      p_state_hash: stateHash,
      p_actor: user.id,
      p_subscription_ids: access.ok ? access.subscriptions.map((s) => s.subscriptionId) : [],
      // null clears the message (the generated type does not model nullable arguments).
      p_status_message: (ready
        ? null
        : access.ok
          ? "Consent granted. Assign the CloudLedger application the Reader role on the subscriptions to monitor, then select Look for subscriptions."
          : access.message) as string,
      p_session_id: live.sessionId,
    })
    .maybeSingle();
  if (error || !bound) {
    // 22023: consumed by a concurrent request — that request owns the outcome.
    if (error?.code !== "22023") await discard();
    const reason =
      error?.code === "23505" ? "duplicate" : error?.code === "CL001" ? "scope" : "invalid";
    return to(`/app/connections/new?consent=${reason}${then}`);
  }
  // Connect-time capability check (G-02), shown on the connection until the first sync.
  // The subscriptions wait for a choice on the connection; no data is collected before it.
  if (access.ok) {
    await recordConnectionCheck(bound.connection_id, user.id, access.capabilities);
    await afterAzureCheck(supabase, bound.connection_id, user.id, access.subscriptions);
  }
  return to(
    `/app/connections?connection=${bound.connection_id}${ready ? "&connected=1" : ""}${then && `&then=${bound.connection_id}`}`,
  );
}
