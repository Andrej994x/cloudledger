"use server";

import { randomUUID } from "node:crypto";
import { failedCheckHealth, type AccessHealth } from "@/lib/domain/access-health";
import { sealCredential } from "@/lib/encryption/vault";
import {
  parsePermissionCheck,
  writePermissionMessage,
  type DirectoryCapabilities,
  type PermissionCheck,
} from "@/lib/domain/directory";
import {
  graphConnectionSchema,
  replaceSecretSchema,
  type GraphConnectionInput,
  type ReplaceSecretInput,
} from "@/lib/validation/connections";
import {
  authed,
  manageable,
  queueInitialSync,
  RATE_LIMITED_RESULT,
  rateLimited,
  SAME_APPLICATION_CODE,
  SAME_APPLICATION_ERROR,
  SHARED_CREDENTIAL_CODE,
  SHARED_CREDENTIAL_ERROR,
} from "@/server/connection-guards";
import { checkGraphAccess, recordGraphCheck, recordPermissionCheck } from "@/server/graph-access";
import { accessError, warningsFor, type GraphWarning } from "@/server/graph-warnings";
import { getLiveSession } from "@/server/live-session";
import { hasRecentMfa, isStepUpError, STEP_UP_RESULT } from "@/server/mfa";

/**
 * Server Functions for the optional Microsoft Graph connection (Microsoft Graph Core, phase 1:
 * the customer's own application). The same rules as for Azure: the database decides who may do
 * it, a recent authenticator code and a live session come first, the secret is tested against
 * exactly the given tenant, sealed and stored in one transaction, and never returned or logged.
 * Disconnecting and deleting use the functions of `connection-actions.ts`, which act on one
 * connection and never on the Azure connection beside it.
 */

export type GraphConnectResult =
  | {
      ok: true;
      connectionId: string;
      sources: DirectoryCapabilities;
      permissions: PermissionCheck;
      syncQueued: boolean;
    }
  | {
      ok: false;
      error: string;
      field?: string;
      stepUp?: true;
      /** Facts to confirm first; nothing was sent to Microsoft or stored yet. */
      confirm?: GraphWarning[];
      /** What Microsoft answered, when the check failed. */
      health?: AccessHealth;
    };

const SESSION_ENDED = {
  ok: false as const,
  error: "Your session has ended. Sign in again; nothing was sent to Microsoft.",
};

const ALREADY_CONNECTED =
  "This client already has a Microsoft Graph connection for this tenant. If its secret no longer works, replace the secret instead.";

export async function connectMicrosoftGraph(
  input: GraphConnectionInput,
): Promise<GraphConnectResult> {
  const parsed = graphConnectionSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form", field: String(issue?.path[0]) };
  }
  const v = parsed.data;
  const { supabase, user } = await authed("/app/connections/new?type=graph");
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  if (!(await getLiveSession(supabase))) return SESSION_ENDED;
  if (await rateLimited(supabase)) return RATE_LIMITED_RESULT;

  const { data: allowed } = await supabase.rpc("can_create_connection", { p_client: v.clientId });
  const { data: client } = await supabase
    .from("clients")
    .select("id, organization_id")
    .eq("id", v.clientId)
    .maybeSingle();
  if (allowed !== true || !client)
    return { ok: false, error: "Choose a client you can manage.", field: "clientId" };

  const checked = await warningsFor(supabase, {
    clientId: v.clientId,
    organizationId: client.organization_id,
    tenantId: v.tenantId,
    userId: user.id,
  });
  if (!checked)
    return {
      ok: false,
      error:
        "CloudLedger could not check which clients already use this tenant. Nothing was sent to Microsoft or saved. Try again.",
    };
  // The database refuses it as well; this says so before anything is sent to Microsoft.
  if (checked.connected) return { ok: false, error: ALREADY_CONNECTED, field: "tenantId" };
  const { warnings } = checked;
  if (warnings.some((w) => !v.confirmed.includes(w.code)))
    return { ok: false, error: "Confirm the points below to continue.", confirm: warnings };

  const access = await checkGraphAccess({
    tenantId: v.tenantId,
    clientId: v.applicationId,
    clientSecret: v.clientSecret,
  });
  if (!access.ok) return accessError(access);

  const connectionId = randomUUID();
  let sealed;
  try {
    sealed = sealCredential(connectionId, { type: "client_secret", clientSecret: v.clientSecret });
  } catch {
    return { ok: false, error: "The credential could not be stored securely. Nothing was saved." };
  }
  const { error } = await supabase.rpc("create_graph_connection", {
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
  });
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error)
    switch (error.code) {
      case "42501":
        return { ok: false, error: "Choose a client you can manage.", field: "clientId" };
      case SAME_APPLICATION_CODE:
        return { ok: false, error: SAME_APPLICATION_ERROR, field: "applicationId" };
      case "23505":
        return {
          ok: false,
          error: ALREADY_CONNECTED,
          field: "tenantId",
        };
      case "22023":
      case "23514":
        return { ok: false, error: "Demo workspaces cannot hold real cloud connections." };
      default:
        return { ok: false, error: "The connection could not be saved. Nothing was saved." };
    }
  await recordGraphCheck(connectionId, user.id, access);
  return {
    ok: true,
    connectionId,
    sources: access.sources,
    permissions: access.permissions,
    syncQueued: await queueInitialSync(supabase, connectionId),
  };
}

/** Tests a new secret against the same tenant and application before it replaces the old one. */
export async function replaceGraphSecret(input: ReplaceSecretInput): Promise<GraphConnectResult> {
  const parsed = replaceSecretSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form" };
  const v = parsed.data;
  const { supabase, user } = await authed("/app/connections");
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  if (!(await getLiveSession(supabase))) return SESSION_ENDED;
  if (await rateLimited(supabase)) return RATE_LIMITED_RESULT;
  const conn = await manageable(supabase, v.connectionId);
  if (
    !conn ||
    conn.provider !== "microsoft_graph" ||
    conn.auth_method !== "service_principal" ||
    !conn.external_tenant_id ||
    !conn.application_id
  )
    return { ok: false, error: "You cannot change the credentials of this connection." };
  const access = await checkGraphAccess({
    tenantId: conn.external_tenant_id,
    clientId: conn.application_id,
    clientSecret: v.clientSecret,
  });
  if (!access.ok) {
    // The finding is about the application, not the secret, so it also holds for this connection.
    if (access.permissions) await recordPermissionCheck(conn.id, user.id, access.permissions);
    return {
      ok: false,
      error: `${access.message} The previous secret is unchanged.`,
      health: failedCheckHealth("graph", access),
    };
  }
  // GR-10: a write permission once found counts until a check shows that it is gone.
  const earlier = parsePermissionCheck(conn.permission_check);
  if (earlier?.result === "write" && access.permissions.result === "not_checked")
    return {
      ok: false,
      error: `${writePermissionMessage(earlier.write)} Whether that changed could not be checked now: the check needs Application.Read.All with admin consent. The previous secret is unchanged.`,
    };
  let sealed;
  try {
    sealed = sealCredential(conn.id, { type: "client_secret", clientSecret: v.clientSecret });
  } catch {
    return { ok: false, error: "The credential could not be stored securely." };
  }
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
          : error.code === "23505"
            ? "Another Microsoft Graph connection of this client already reads this tenant. Delete it first, or delete this one."
            : error.code === SHARED_CREDENTIAL_CODE
              ? SHARED_CREDENTIAL_ERROR
              : "The credential could not be stored securely. The previous secret is unchanged.",
    };
  await recordGraphCheck(conn.id, user.id, access);
  return {
    ok: true,
    connectionId: conn.id,
    sources: access.sources,
    permissions: access.permissions,
    syncQueued: await queueInitialSync(supabase, conn.id),
  };
}
