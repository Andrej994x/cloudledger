"use server";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ConnectionCheck } from "@/lib/cloud/providers/azure/probes";
import { sealCredential } from "@/lib/encryption/vault";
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
import { recordConnectionCheck } from "@/server/connection-check";
import { getLiveSession } from "@/server/live-session";
import { hasRecentMfa, isStepUpError, STEP_UP_RESULT } from "@/server/mfa";
import { CONSENT_COOKIE, consentCookieOptions, type ConsentState } from "@/server/azure-consent";
import { pkcePair, randomToken, sha256Hex, signInUrl } from "@/server/azure-identity";

/**
 * Server Functions for connecting cloud tenants.
 *
 * Authorization is always decided by the database with the caller's own session. Credential
 * changes are single database transactions (`create_service_principal_connection`,
 * `replace_connection_credential`, `revoke_connection_access`) that re-check
 * `connections.manage` for the caller while holding their membership rows, so a member removed
 * while Azure validation runs cannot complete the change. Secrets are validated, sealed with
 * the server's key and stored in one request and are never returned, logged or persisted in
 * plaintext.
 */

export type ConnectResult =
  | {
      ok: true;
      connectionId: string;
      subscriptions: { subscriptionId: string; displayName: string; state: string | null }[];
      syncQueued: boolean;
      /** Connect-time read-only result per capability (G-02); absent when not checked. */
      capabilities?: ConnectionCheck;
    }
  | { ok: false; error: string; field?: string; stepUp?: true };

type SimpleResult = { ok: true } | { ok: false; error: string; stepUp?: true };

const SESSION_ENDED_RESULT = {
  ok: false as const,
  error: "Your session has ended. Sign in again; nothing was sent to Azure.",
};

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
  // Step-up first: nothing is sent to Azure without a recent authenticator code.
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  // And only for a session the database still considers live (A08-NV-3, IR-05).
  if (!(await getLiveSession(supabase))) return SESSION_ENDED_RESULT;
  if (await rateLimited(supabase))
    return { ok: false, error: "Too many connection attempts. Try again in an hour." };

  // Cheap pre-check before contacting Azure; the binding check is repeated by the database
  // in the same transaction that stores the connection and its credential.
  const { data: allowed } = await supabase.rpc("can_create_connection", { p_client: v.clientId });
  if (allowed !== true)
    return { ok: false, error: "Choose a client you can manage.", field: "clientId" };

  const access = await checkAzureAccess(
    { tenantId: v.tenantId, clientId: v.applicationId, clientSecret: v.clientSecret },
    { probe: true },
  );
  if (!access.ok) {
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
  // The envelope is bound to the connection id (AAD), so the id is chosen here.
  const connectionId = randomUUID();
  let sealed;
  try {
    sealed = sealCredential(connectionId, { type: "client_secret", clientSecret: v.clientSecret });
  } catch {
    return { ok: false, error: "The credential could not be stored securely. Nothing was saved." };
  }
  // One transaction: connection row, encrypted credential and audit event, or nothing.
  const { error } = await supabase.rpc("create_service_principal_connection", {
    p_id: connectionId,
    p_client: v.clientId,
    p_display_name: v.displayName,
    p_tenant_id: v.tenantId,
    p_application_id: v.applicationId,
    p_key_version: sealed.keyVersion,
    p_iv: sealed.iv,
    p_auth_tag: sealed.authTag,
    p_ciphertext: sealed.ciphertext,
    p_expires_at: v.secretExpiresOn ? `${v.secretExpiresOn}T00:00:00Z` : undefined,
    p_subscription_count: access.subscriptions.length,
  });
  if (error) {
    if (isStepUpError(error)) return STEP_UP_RESULT;
    if (error.code === "42501")
      return { ok: false, error: "Choose a client you can manage.", field: "clientId" };
    if (error.code === "23505" || error.code === "22023")
      return { ok: false, error: insertError(error.code) };
    return { ok: false, error: "The connection could not be saved. Nothing was saved." };
  }
  await recordConnectionCheck(connectionId, user.id, access.capabilities);
  const syncQueued = await queueInitialSync(supabase, connectionId);
  return {
    ok: true,
    connectionId,
    subscriptions: access.subscriptions,
    syncQueued,
    ...(access.capabilities ? { capabilities: access.capabilities } : {}),
  };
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
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  if (!(await getLiveSession(supabase))) return SESSION_ENDED_RESULT;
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
  let sealed;
  try {
    sealed = sealCredential(conn.id, { type: "client_secret", clientSecret: v.clientSecret });
  } catch {
    return { ok: false, error: "The credential could not be stored securely." };
  }
  // One transaction: permission re-checked for the caller, credential replaced, connection
  // re-enabled if it was disabled or failed, audit event written.
  const { error } = await supabase.rpc("replace_connection_credential", {
    p_connection_id: conn.id,
    p_key_version: sealed.keyVersion,
    p_iv: sealed.iv,
    p_auth_tag: sealed.authTag,
    p_ciphertext: sealed.ciphertext,
    p_expires_at: v.secretExpiresOn ? `${v.secretExpiresOn}T00:00:00Z` : undefined,
  });
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error)
    return {
      ok: false,
      error:
        error.code === "42501"
          ? "You cannot change the credentials of this connection."
          : "The credential could not be stored securely. The previous credential is unchanged.",
    };
  const syncQueued = await queueInitialSync(supabase, conn.id);
  return { ok: true, connectionId: conn.id, subscriptions: access.subscriptions, syncQueued };
}

/**
 * Destroys the stored credential, disables the connection and cancels its queued and running
 * synchronizations, in one transaction that re-checks the caller's permission. Synced data is
 * kept.
 */
export async function revokeConnectionCredential(connectionId: string): Promise<SimpleResult> {
  if (typeof connectionId !== "string") return { ok: false, error: "Unknown connection" };
  const { supabase } = await authed("/app/connections");
  const { error } = await supabase.rpc("revoke_connection_access", {
    p_connection_id: connectionId,
  });
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error)
    return {
      ok: false,
      error:
        error.code === "42501"
          ? "You cannot change this connection."
          : "The credential could not be revoked. Nothing was changed; try again.",
    };
  return { ok: true };
}

/**
 * Removes the connection and CloudLedger's copy of its data. Nothing changes in Azure; the
 * customer should also delete the service principal or its secret there.
 */
export async function deleteConnection(connectionId: string): Promise<SimpleResult> {
  if (typeof connectionId !== "string") return { ok: false, error: "Unknown connection" };
  const { supabase } = await authed("/app/connections");
  const { data, error } = await supabase
    .from("cloud_connections")
    .delete()
    .eq("id", connectionId)
    .select("id");
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error || !data?.length) return { ok: false, error: "You cannot remove this connection." };
  return { ok: true };
}

/**
 * Wizard path 2: Microsoft Entra admin consent for CloudLedger's multi-tenant application.
 * Creates a pending connection and its one-time consent transaction, and returns the Microsoft
 * sign-in URL. /api/azure/consent/signin and /callback complete it (F-155).
 */
export async function startAzureConsent(
  input: ConsentStartInput,
): Promise<
  { ok: true; url: string } | { ok: false; error: string; field?: string; stepUp?: true }
> {
  const parsed = consentStartSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form", field: String(issue?.path[0]) };
  }
  const env = serverEnv();
  if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET)
    return { ok: false, error: "Multi-tenant consent is not configured on this server." };
  const { supabase, user } = await authed("/app/connections/new");
  // One transaction that re-checks `connections.manage` on the client for the caller.
  const { data: connectionId, error } = await supabase.rpc("start_consent_connection", {
    p_client: parsed.data.clientId,
    p_display_name: parsed.data.displayName,
    p_application_id: env.AZURE_MULTITENANT_CLIENT_ID,
  });
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error || !connectionId)
    return error?.code === "42501" || !error
      ? { ok: false, error: "Choose a client you can manage.", field: "clientId" }
      : { ok: false, error: insertError(error.code) };
  // F-155: open the one-time server-side transaction (state and nonce stored as hashes), bound
  // to this live aal2 session (A06-001): only it can continue the flow.
  const live = await getLiveSession(supabase);
  if (!live || live.aal !== "aal2") {
    await supabase.from("cloud_connections").delete().eq("id", connectionId);
    return STEP_UP_RESULT;
  }
  const state = randomToken();
  const nonce = randomToken();
  const pkce = pkcePair();
  const begun = await createAdminClient().rpc("azure_consent_begin", {
    p_connection_id: connectionId,
    p_actor: user.id,
    p_state_hash: sha256Hex(state),
    p_nonce_hash: sha256Hex(nonce),
    p_session_id: live.sessionId,
  });
  if (begun.error) {
    await supabase.from("cloud_connections").delete().eq("id", connectionId);
    return { ok: false, error: "The consent request could not be started. Try again." };
  }
  const payload: ConsentState = { state, userId: user.id, verifier: pkce.verifier };
  (await cookies()).set(CONSENT_COOKIE, JSON.stringify(payload), consentCookieOptions);
  // Step 2: the approving Microsoft account signs in first; admin consent follows in the
  // tenant taken from its verified ID token (see /api/azure/consent/signin).
  return {
    ok: true,
    url: signInUrl({
      clientId: env.AZURE_MULTITENANT_CLIENT_ID,
      redirectUri: `${appUrl()}/api/azure/consent/signin`,
      state,
      nonce,
      codeChallenge: pkce.challenge,
    }),
  };
}
