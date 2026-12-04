import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { checkAzureAccess } from "@/server/azure-access";
import { CONSENT_COOKIE, parseConsentCookie, sameState } from "@/server/azure-consent";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Return leg of Microsoft Entra admin consent. Verifies the one-time state cookie, that the
 * same signed-in user started the flow and may still manage the connection, then records the
 * consenting tenant and checks read access. Only fixed, same-origin redirects are issued.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const saved = parseConsentCookie(jar.get(CONSENT_COOKIE)?.value);
  jar.delete({ name: CONSENT_COOKIE, path: "/api/azure/consent" });
  const to = (path: string) => NextResponse.redirect(new URL(path, appUrl()));

  if (!saved || !sameState(saved.state, params.get("state")))
    return to("/app/connections/new?consent=invalid");

  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user || user.id !== saved.userId) return to("/login?next=/app/connections");

  const { data: allowed } = await supabase.rpc("can_manage_connection", {
    p_connection_id: saved.connectionId,
  });
  if (allowed !== true) return to("/app/connections/new?consent=invalid");
  const discard = () => supabase.from("cloud_connections").delete().eq("id", saved.connectionId);

  const tenant = params.get("tenant");
  if (
    params.get("error") ||
    params.get("admin_consent") !== "True" ||
    !tenant ||
    !GUID.test(tenant)
  ) {
    await discard();
    return to("/app/connections/new?consent=denied");
  }

  const env = serverEnv();
  if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET) {
    await discard();
    return to("/app/connections/new?consent=unconfigured");
  }

  const admin = createAdminClient();
  const { data: updated, error } = await admin
    .from("cloud_connections")
    .update({ external_tenant_id: tenant.toLowerCase() })
    .eq("id", saved.connectionId)
    .eq("auth_method", "multi_tenant_consent")
    .eq("status", "pending")
    .is("external_tenant_id", null)
    .select("id, organization_id, client_id");
  if (error || !updated?.length) {
    await discard();
    return to(`/app/connections/new?consent=${error?.code === "23505" ? "duplicate" : "invalid"}`);
  }
  const conn = updated[0]!;

  const access = await checkAzureAccess({
    tenantId: tenant,
    clientId: env.AZURE_MULTITENANT_CLIENT_ID,
    clientSecret: env.AZURE_MULTITENANT_CLIENT_SECRET,
  });
  const ready = access.ok && access.subscriptions.length > 0;
  await admin
    .from("cloud_connections")
    .update({
      status_message: ready
        ? null
        : access.ok
          ? "Consent granted. Assign the CloudLedger application the Reader role on the subscriptions to monitor, then select Sync now."
          : access.message,
      last_validated_at: new Date().toISOString(),
    })
    .eq("id", conn.id)
    .eq("organization_id", conn.organization_id);
  await supabase.rpc("record_audit_event", {
    p_org: conn.organization_id,
    p_action: "connection.validated",
    p_target_type: "connection",
    p_target_id: conn.id,
    p_client: conn.client_id,
    p_metadata: {
      auth_method: "multi_tenant_consent",
      subscriptions: access.ok ? access.subscriptions.length : 0,
    },
  });
  if (ready) await supabase.rpc("request_sync", { p_connection_id: conn.id, p_kind: "full" });
  return to(`/app/connections?connection=${conn.id}${ready ? "&connected=1" : ""}`);
}
