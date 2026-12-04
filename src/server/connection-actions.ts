"use server";

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revokeCredential, storeCredential } from "@/lib/encryption/vault";
import { appUrl } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import {
  consentStartSchema,
  replaceSecretSchema,
  servicePrincipalSchema,
  type ConsentStartInput,
  type ReplaceSecretInput,
  type ServicePrincipalInput,
} from "@/lib/validation/connections";
import { checkAzureAccess } from "@/server/azure-access";
import { CONSENT_COOKIE, consentCookieOptions, type ConsentState } from "@/server/azure-consent";

/**
 * Server Functions for connecting cloud tenants.
 *
 * Authorization is always decided by the database with the caller's own session: the
 * connection row is inserted through RLS (`connections.manage` on the client) and later
 * operations check `can_manage_connection`. Only after that does the server use the
 * privileged credential vault. Secrets are validated, encrypted and stored in one request
 * and are never returned, logged or persisted in plaintext.
 */

export type ConnectResult =
  | {
      ok: true;
      connectionId: string;
      subscriptions: { subscriptionId: string; displayName: string; state: string | null }[];
      syncQueued: boolean;
    }
  | { ok: false; error: string; field?: string };

async function authed(next: string) {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return { supabase, user };
}

type UserDb = Awaited<ReturnType<typeof createClient>>;

async function rateLimited(supabase: UserDb) {
  const { data } = await supabase.rpc("check_rate_limit", {
    p_action: "connections.validate",
    p_limit: 15,
    p_window_seconds: 3600,
  });
  return data !== true;
}

function insertError(code: string | undefined): string {
  if (code === "23505") return "This tenant and application are already connected for this client.";
  if (code === "22023") return "Demo workspaces cannot hold real cloud connections.";
  return "You do not have permission to connect cloud accounts for this client.";
}

async function queueInitialSync(supabase: UserDb, connectionId: string) {
  const { error } = await supabase.rpc("request_sync", {
    p_connection_id: connectionId,
    p_kind: "full",
  });
  return !error;
}

/** Wizard path 1: an existing service principal (tenant ID, application ID, client secret). */
export async function connectServicePrincipal(
  input: ServicePrincipalInput,
): Promise<ConnectResult> {
  const parsed = servicePrincipalSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form", field: String(issue?.path[0]) };
  }
  const v = parsed.data;
  const { supabase, user } = await authed("/app/connections/new");
  if (await rateLimited(supabase))
    return { ok: false, error: "Too many connection attempts. Try again in an hour." };

  const { data: client } = await supabase
    .from("clients")
    .select("id, organization_id")
    .eq("id", v.clientId)
    .maybeSingle();
  if (!client) return { ok: false, error: "Choose a client you can manage.", field: "clientId" };

  const { data: row, error } = await supabase
    .from("cloud_connections")
    .insert({
      organization_id: client.organization_id,
      client_id: client.id,
      provider: "azure",
      display_name: v.displayName,
      auth_method: "service_principal",
      external_tenant_id: v.tenantId.toLowerCase(),
      application_id: v.applicationId.toLowerCase(),
      status: "pending",
      created_by: user.id,
    })
    .select("id")
    .single();
  if (error || !row) return { ok: false, error: insertError(error?.code) };

  const discard = () => supabase.from("cloud_connections").delete().eq("id", row.id);
  const access = await checkAzureAccess({
    tenantId: v.tenantId,
    clientId: v.applicationId,
    clientSecret: v.clientSecret,
  });
  if (!access.ok) {
    await discard();
    return {
      ok: false,
      error: access.message,
      field:
        access.reason === "tenant_not_found"
          ? "tenantId"
          : access.reason === "invalid_credentials"
            ? "clientSecret"
            : undefined,
    };
  }
  try {
    await storeCredential(
      row.id,
      { type: "client_secret", clientSecret: v.clientSecret },
      v.secretExpiresOn ? `${v.secretExpiresOn}T00:00:00Z` : null,
    );
  } catch {
    await discard();
    return { ok: false, error: "The credential could not be stored securely. Nothing was saved." };
  }
  await supabase.rpc("record_audit_event", {
    p_org: client.organization_id,
    p_action: "connection.validated",
    p_target_type: "connection",
    p_target_id: row.id,
    p_client: client.id,
    p_metadata: { subscriptions: access.subscriptions.length, auth_method: "service_principal" },
  });
  const syncQueued = await queueInitialSync(supabase, row.id);
  return { ok: true, connectionId: row.id, subscriptions: access.subscriptions, syncQueued };
}

async function manageable(supabase: UserDb, connectionId: string) {
  const { data } = await supabase.rpc("can_manage_connection", { p_connection_id: connectionId });
  if (data !== true) return null;
  const { data: conn } = await supabase
    .from("cloud_connections")
    .select("id, organization_id, client_id, auth_method, external_tenant_id, application_id")
    .eq("id", connectionId)
    .maybeSingle();
  return conn;
}

/** Replaces the client secret of a service-principal connection (after validating it). */
export async function replaceConnectionSecret(input: ReplaceSecretInput): Promise<ConnectResult> {
  const parsed = replaceSecretSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form" };
  const v = parsed.data;
  const { supabase } = await authed("/app/connections");
  if (await rateLimited(supabase))
    return { ok: false, error: "Too many connection attempts. Try again in an hour." };
  const conn = await manageable(supabase, v.connectionId);
  if (
    !conn ||
    conn.auth_method !== "service_principal" ||
    !conn.external_tenant_id ||
    !conn.application_id
  )
    return { ok: false, error: "You cannot change the credentials of this connection." };

  const access = await checkAzureAccess({
    tenantId: conn.external_tenant_id,
    clientId: conn.application_id,
    clientSecret: v.clientSecret,
  });
  if (!access.ok) return { ok: false, error: access.message, field: "clientSecret" };
  try {
    await storeCredential(
      conn.id,
      { type: "client_secret", clientSecret: v.clientSecret },
      v.secretExpiresOn ? `${v.secretExpiresOn}T00:00:00Z` : null,
    );
  } catch {
    return { ok: false, error: "The credential could not be stored securely." };
  }
  // Re-enable a connection that was disabled by revoking its previous credential.
  await createAdminClient()
    .from("cloud_connections")
    .update({ status: "pending", status_message: null })
    .eq("id", conn.id)
    .eq("organization_id", conn.organization_id)
    .in("status", ["disabled", "error"]);
  await supabase.rpc("record_audit_event", {
    p_org: conn.organization_id,
    p_action: "connection.credentials_replaced",
    p_target_type: "connection",
    p_target_id: conn.id,
    p_client: conn.client_id,
  });
  const syncQueued = await queueInitialSync(supabase, conn.id);
  return { ok: true, connectionId: conn.id, subscriptions: access.subscriptions, syncQueued };
}

/** Destroys the stored credential and disables the connection. Synced data is kept. */
export async function revokeConnectionCredential(
  connectionId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (typeof connectionId !== "string") return { ok: false, error: "Unknown connection" };
  const { supabase } = await authed("/app/connections");
  const conn = await manageable(supabase, connectionId);
  if (!conn) return { ok: false, error: "You cannot change this connection." };
  try {
    if (conn.auth_method === "service_principal") await revokeCredential(conn.id);
  } catch {
    return { ok: false, error: "The credential could not be revoked. Try again." };
  }
  await createAdminClient()
    .from("cloud_connections")
    .update({
      status: "disabled",
      status_message: "Credential revoked. Provide a new secret to resume synchronization.",
    })
    .eq("id", conn.id)
    .eq("organization_id", conn.organization_id);
  await supabase.rpc("record_audit_event", {
    p_org: conn.organization_id,
    p_action: "connection.credentials_revoked",
    p_target_type: "connection",
    p_target_id: conn.id,
    p_client: conn.client_id,
  });
  return { ok: true };
}

/**
 * Removes the connection and CloudLedger's copy of its data. Nothing changes in Azure; the
 * customer should also delete the service principal or its secret there.
 */
export async function deleteConnection(
  connectionId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (typeof connectionId !== "string") return { ok: false, error: "Unknown connection" };
  const { supabase } = await authed("/app/connections");
  const { data, error } = await supabase
    .from("cloud_connections")
    .delete()
    .eq("id", connectionId)
    .select("id");
  if (error || !data?.length) return { ok: false, error: "You cannot remove this connection." };
  return { ok: true };
}

/**
 * Wizard path 2: Microsoft Entra admin consent for CloudLedger's multi-tenant application.
 * Creates a pending connection and returns the consent URL; the callback route completes it.
 */
export async function startAzureConsent(
  input: ConsentStartInput,
): Promise<{ ok: true; url: string } | { ok: false; error: string; field?: string }> {
  const parsed = consentStartSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form", field: String(issue?.path[0]) };
  }
  const env = serverEnv();
  if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET)
    return { ok: false, error: "Multi-tenant consent is not configured on this server." };
  const { supabase, user } = await authed("/app/connections/new");
  const { data: client } = await supabase
    .from("clients")
    .select("id, organization_id")
    .eq("id", parsed.data.clientId)
    .maybeSingle();
  if (!client) return { ok: false, error: "Choose a client you can manage.", field: "clientId" };
  const { data: row, error } = await supabase
    .from("cloud_connections")
    .insert({
      organization_id: client.organization_id,
      client_id: client.id,
      provider: "azure",
      display_name: parsed.data.displayName,
      auth_method: "multi_tenant_consent",
      application_id: env.AZURE_MULTITENANT_CLIENT_ID.toLowerCase(),
      status: "pending",
      status_message: "Waiting for administrator consent in Microsoft Entra ID.",
      created_by: user.id,
    })
    .select("id")
    .single();
  if (error || !row) return { ok: false, error: insertError(error?.code) };

  const state = randomBytes(32).toString("base64url");
  const payload: ConsentState = { connectionId: row.id, state, userId: user.id };
  (await cookies()).set(CONSENT_COOKIE, JSON.stringify(payload), consentCookieOptions);
  const url = new URL("https://login.microsoftonline.com/organizations/v2.0/adminconsent");
  url.searchParams.set("client_id", env.AZURE_MULTITENANT_CLIENT_ID);
  url.searchParams.set("scope", "https://management.azure.com/.default");
  url.searchParams.set("redirect_uri", `${appUrl()}/api/azure/consent/callback`);
  url.searchParams.set("state", state);
  return { ok: true, url: url.toString() };
}
