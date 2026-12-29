"use server";

import { nameForService } from "@/lib/domain/connection-name";
import { randomUUID } from "node:crypto";
import type { ConnectionCheck } from "@/lib/cloud/providers/azure/probes";
import { failedCheckHealth, type AccessHealth } from "@/lib/domain/access-health";
import { signInReason } from "@/lib/domain/sign-in";
import {
  parsePermissionCheck,
  writePermissionMessage,
  type DirectoryCapabilities,
  type PermissionCheck,
} from "@/lib/domain/directory";
import { sameApplication, type ApplicationIds } from "@/lib/domain/shared-application";
import { loadShareableCredential, sealCredential } from "@/lib/encryption/vault";
import {
  replaceSecretSchema,
  sharedApplicationSchema,
  storedApplicationSchema,
  type ReplaceSecretInput,
  type SharedApplicationInput,
  type StoredApplicationInput,
} from "@/lib/validation/connections";
import { checkAzureAccess, type AccessCheck } from "@/server/azure-access";
import {
  afterAzureCheck,
  recordConnectionCheck,
  type AfterAzureCheck,
} from "@/server/connection-check";
import {
  authed,
  manageable,
  queueSync,
  RATE_LIMITED_RESULT,
  rateLimited,
  SAME_APPLICATION_CODE,
  SAME_APPLICATION_ERROR,
  SHARED_CREDENTIAL_CODE,
  SHARED_CREDENTIAL_ERROR,
  type UserDb,
} from "@/server/connection-guards";
import {
  checkGraphAccess,
  recordGraphCheck,
  recordPermissionCheck,
  type GraphAccessCheck,
} from "@/server/graph-access";
import { accessError, warningsFor, type GraphWarning } from "@/server/graph-warnings";
import { getLiveSession } from "@/server/live-session";
import { hasRecentMfa, isStepUpError, STEP_UP_RESULT } from "@/server/mfa";

/**
 * Server Functions for one App Registration that serves both Azure and Microsoft Graph of one
 * client (GR-11, plan 3.9). Azure and Graph stay two connections, each with its own checks,
 * status, jobs, data and sealed copy of the secret. What is shared is the identity, so its secret
 * changes for both in one transaction. Rules as for the separate connections: the database
 * decides who may do it, a recent authenticator code and a live session come first, and no secret
 * is returned or logged.
 */

export type Side<T> =
  | ({ connected: true; connectionId: string; syncQueued: boolean } & T)
  | { connected: false; error: string; health?: AccessHealth };
export type AzureSide = Side<{
  subscriptions: number;
  next: AfterAzureCheck["next"];
  capabilities?: ConnectionCheck;
}>;
export type GraphSide = Side<{ sources: DirectoryCapabilities; permissions: PermissionCheck }>;

type Failure = {
  ok: false;
  error: string;
  field?: string;
  stepUp?: true;
  /** Facts to confirm first; nothing was sent to Microsoft or stored yet. */
  confirm?: GraphWarning[];
  /** What each service answered, when a check failed. */
  health?: { azure?: AccessHealth; graph?: AccessHealth };
};
export type SharedConnectResult = { ok: true; azure: AzureSide; graph: GraphSide } | Failure;
export type StoredApplicationResult = { ok: true; azure?: AzureSide; graph?: GraphSide } | Failure;
/** After a replacement: what each service answered to the new secret; null when it was read. */
export type SharedReplaceResult =
  | {
      ok: true;
      azure: { problem: AccessHealth | null; next?: AfterAzureCheck["next"]; syncQueued: boolean };
      graph: { problem: AccessHealth | null; syncQueued: boolean };
    }
  | Failure;

const SESSION_ENDED: Failure = {
  ok: false,
  error: "Your session has ended. Sign in again; nothing was sent to Microsoft.",
};
const NOT_STORED = "The credential could not be stored securely.";
const SECRET_CHANGED =
  "The secret of this application was replaced meanwhile, so Microsoft Graph was not connected with it. Add it to the Azure connection; the secret is not entered again.";
const NOT_MANAGEABLE = "You cannot change this connection.";
const WARNINGS_UNKNOWN: Failure = {
  ok: false,
  error:
    "CloudLedger could not check which clients already use this tenant. Nothing was sent to Microsoft or saved. Try again.",
};
const OTHER_GRAPH_CONNECTION =
  "This client already reads the directory of this tenant through another application. Disconnect that Microsoft Graph connection first; its data is kept for 30 days.";

type Provider = "azure" | "microsoft_graph";
const NAME: Record<Provider, string> = { azure: "Azure", microsoft_graph: "Microsoft Graph" };
const asProvider = (p: string): Provider | null =>
  p === "azure" || p === "microsoft_graph" ? p : null;
const other = (p: Provider): Provider => (p === "azure" ? "microsoft_graph" : "azure");
const graphName = (name: string) => nameForService(name, "Microsoft Graph");
const expiresAt = (day: string | undefined) => (day ? `${day}T00:00:00Z` : undefined);
const sealedArgs = (id: string, clientSecret: string) => {
  const s = sealCredential(id, { type: "client_secret", clientSecret });
  return { iv: s.iv, tag: s.authTag, ciphertext: s.ciphertext, version: s.keyVersion };
};

/** The connections of the client that use the same application, as the caller may see them. */
async function connectionsOf(supabase: UserDb, c: ApplicationIds) {
  const { data, error } = await supabase
    .from("cloud_connections")
    .select(
      "id, client_id, provider, auth_method, external_tenant_id, application_id, status, permission_check, credential_updated_at",
    )
    .eq("client_id", c.clientId);
  if (error || !data) return null;
  return data.filter((r) =>
    sameApplication(
      { clientId: r.client_id, tenantId: r.external_tenant_id, applicationId: r.application_id },
      c,
    ),
  );
}

async function azureSide(
  supabase: UserDb,
  userId: string,
  id: string,
  access: Extract<AccessCheck, { ok: true }>,
  startSync: boolean,
): Promise<AzureSide> {
  await recordConnectionCheck(id, userId, access.capabilities);
  return {
    connected: true,
    connectionId: id,
    subscriptions: access.subscriptions.length,
    ...(await afterAzureCheck(supabase, id, userId, access.subscriptions, startSync)),
    ...(access.capabilities ? { capabilities: access.capabilities } : {}),
  };
}

async function graphSide(
  supabase: UserDb,
  userId: string,
  id: string,
  access: Extract<GraphAccessCheck, { ok: true }>,
  startSync: boolean,
): Promise<GraphSide> {
  await recordGraphCheck(id, userId, access);
  return {
    connected: true,
    connectionId: id,
    sources: access.sources,
    permissions: access.permissions,
    syncQueued: startSync && (await queueSync(supabase, id)),
  };
}

const notConnected = (
  service: "azure" | "graph",
  failure: { reason: string; message: string },
) => ({
  connected: false as const,
  error: failure.message,
  health: failedCheckHealth(service, failure),
});

/** Why the second connection of an application was not stored. The first one is unchanged. */
function shareError(code: string | undefined, target: Provider): string {
  if (code === "23505")
    return target === "microsoft_graph"
      ? OTHER_GRAPH_CONNECTION
      : "This application is already connected to Azure for this client. Reload the page.";
  if (code === SAME_APPLICATION_CODE) return SAME_APPLICATION_ERROR;
  if (code === SHARED_CREDENTIAL_CODE) return SHARED_CREDENTIAL_ERROR;
  if (code === "42501") return NOT_MANAGEABLE;
  return `The ${NAME[target]} connection could not be saved.`;
}

/**
 * One new application for both. Azure and Microsoft Graph are checked and stored separately: when
 * one of them is not approved yet, the other is connected and the missing one can be added later
 * without entering the secret again. A permission in Microsoft Graph that allows changes refuses
 * both (GR-10), because the same secret would hold it.
 */
export async function connectSharedApplication(
  input: SharedApplicationInput,
): Promise<SharedConnectResult> {
  const parsed = sharedApplicationSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form", field: String(issue?.path[0]) };
  }
  const v = parsed.data;
  const { supabase, user } = await authed("/app/connections/new?see=both");
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  const live = await getLiveSession(supabase);
  if (!live) return SESSION_ENDED;
  if (await rateLimited(supabase)) return RATE_LIMITED_RESULT;

  const { data: allowed } = await supabase.rpc("can_create_connection", { p_client: v.clientId });
  const { data: client } = await supabase
    .from("clients")
    .select("id, organization_id")
    .eq("id", v.clientId)
    .maybeSingle();
  if (allowed !== true || !client)
    return { ok: false, error: "Choose a client you can manage.", field: "clientId" };
  const existing = await connectionsOf(supabase, v);
  const checked = await warningsFor(supabase, {
    clientId: v.clientId,
    organizationId: client.organization_id,
    tenantId: v.tenantId,
    userId: user.id,
  });
  if (!existing || !checked) return WARNINGS_UNKNOWN;
  const { warnings } = checked;
  if (existing.length > 0)
    return {
      ok: false,
      error: existing.some((c) => c.status !== "disabled")
        ? "This application is already connected for this client. Go back to the first step and choose it there; its secret is not entered again."
        : "This application has a disconnected connection for this client. Replace its secret on the connections page to connect it again, then add the other service there.",
      field: "applicationId",
    };
  // Another application already reads this directory for this client: said before anything is sent.
  if (checked.connected) return { ok: false, error: OTHER_GRAPH_CONNECTION, field: "tenantId" };
  if (warnings.some((w) => !v.confirmed.includes(w.code)))
    return { ok: false, error: "Confirm the points below to continue.", confirm: warnings };

  const credentials = {
    tenantId: v.tenantId,
    clientId: v.applicationId,
    clientSecret: v.clientSecret,
  };
  const [azure, graph] = await Promise.all([
    checkAzureAccess(credentials, { probe: true }),
    checkGraphAccess(credentials),
  ]);
  if (!graph.ok && graph.permissions)
    return {
      ok: false,
      error: `${graph.message} The secret would be stored for Azure too, so nothing was saved for either.`,
      health: { graph: failedCheckHealth("graph", graph) },
    };
  if (!azure.ok && !graph.ok)
    return {
      ...accessError(graph),
      error:
        graph.signIn === "rejected"
          ? `${graph.message} Nothing was saved.`
          : `Azure: ${azure.message} Microsoft Graph: ${graph.message} Nothing was saved.`,
      health: {
        azure: failedCheckHealth("azure", azure),
        graph: failedCheckHealth("graph", graph),
      },
    };

  const expires = expiresAt(v.secretExpiresOn);
  const create = async (provider: Provider) => {
    const id = randomUUID();
    const s = sealedArgs(id, v.clientSecret);
    const args = {
      p_id: id,
      p_client: v.clientId,
      p_display_name: provider === "azure" ? v.displayName : graphName(v.displayName),
      p_tenant_id: v.tenantId,
      p_application_id: v.applicationId,
      p_key_version: s.version,
      p_iv: s.iv,
      p_auth_tag: s.tag,
      p_ciphertext: s.ciphertext,
      p_expires_at: expires,
    };
    const { error } =
      provider === "azure"
        ? await supabase.rpc("create_service_principal_connection", {
            ...args,
            p_subscription_count: azure.ok ? azure.subscriptions.length : 0,
          })
        : await supabase.rpc("create_graph_connection", args);
    return { id, error };
  };

  const first: Provider = azure.ok ? "azure" : "microsoft_graph";
  let source;
  try {
    source = await create(first);
  } catch {
    return { ok: false, error: `${NOT_STORED} Nothing was saved.` };
  }
  if (isStepUpError(source.error)) return STEP_UP_RESULT;
  if (source.error)
    switch (source.error.code) {
      case "42501":
        return { ok: false, error: "Choose a client you can manage.", field: "clientId" };
      case SAME_APPLICATION_CODE:
        return { ok: false, error: SAME_APPLICATION_ERROR, field: "applicationId" };
      case "23505":
        return {
          ok: false,
          error: first === "azure" ? shareError("23505", "azure") : OTHER_GRAPH_CONNECTION,
        };
      case "22023":
      case "23514":
        return { ok: false, error: "Demo workspaces cannot hold real cloud connections." };
      default:
        return { ok: false, error: "The connection could not be saved. Nothing was saved." };
    }

  // One service is not approved yet: the other one is connected on its own.
  if (!azure.ok)
    return {
      ok: true,
      azure: notConnected("azure", azure),
      graph: graph.ok
        ? await graphSide(supabase, user.id, source.id, graph, v.startSync)
        : notConnected("graph", graph),
    };
  let second: GraphSide = graph.ok
    ? { connected: false, error: NOT_STORED }
    : notConnected("graph", graph);
  if (graph.ok) {
    const stored = await loadShareableCredential(source.id, user.id, live.sessionId);
    if (stored.ok && stored.clientSecret !== v.clientSecret)
      // Replaced by somebody else since it was checked: the answer above is about another secret.
      second = { connected: false, error: SECRET_CHANGED };
    else if (stored.ok) {
      const added = await share(supabase, {
        sourceId: source.id,
        stored,
        target: "microsoft_graph",
        targetId: randomUUID(),
        displayName: graphName(v.displayName),
      });
      second = added.ok
        ? await graphSide(supabase, user.id, added.id, graph, v.startSync)
        : { connected: false, error: added.error };
    }
  }
  return {
    ok: true,
    azure: await azureSide(supabase, user.id, source.id, azure, v.startSync),
    graph: second,
  };
}

/** Stores the other connection, if the source still holds the secret that was checked. */
async function share(
  supabase: UserDb,
  o: {
    sourceId: string;
    stored: { revision: number; clientSecret: string };
    target: Provider;
    targetId: string;
    displayName: string;
  },
): Promise<{ ok: true; id: string } | { ok: false; error: string; stepUp?: true }> {
  let s;
  try {
    s = sealedArgs(o.targetId, o.stored.clientSecret);
  } catch {
    return { ok: false, error: NOT_STORED };
  }
  const { data, error } = await supabase.rpc("connect_shared_application", {
    p_source: o.sourceId,
    p_source_revision: o.stored.revision,
    p_id: o.targetId,
    p_display_name: o.displayName,
    p_key_version: s.version,
    p_iv: s.iv,
    p_auth_tag: s.tag,
    p_ciphertext: s.ciphertext,
  });
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error || !data) return { ok: false, error: shareError(error?.code, o.target) };
  return { ok: true, id: data };
}

/**
 * Adds the other service to the application of an existing connection, or resumes it after it was
 * disconnected. The stored secret is checked against the other service first; the existing
 * connection, its data and its jobs are not touched, whatever the result.
 */
export async function connectWithStoredApplication(
  input: StoredApplicationInput,
): Promise<StoredApplicationResult> {
  const parsed = storedApplicationSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form", field: String(issue?.path[0]) };
  }
  const v = parsed.data;
  const { supabase, user } = await authed("/app/connections/new?see=both");
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  const live = await getLiveSession(supabase);
  if (!live) return SESSION_ENDED;
  if (await rateLimited(supabase)) return RATE_LIMITED_RESULT;

  const source = await manageable(supabase, v.sourceId);
  const from = source && asProvider(source.provider);
  if (
    !source ||
    !from ||
    source.auth_method !== "service_principal" ||
    !source.external_tenant_id ||
    !source.application_id
  )
    return {
      ok: false,
      error: "Choose a connection with its own application that you can manage.",
      field: "sourceId",
    };
  const target = other(from);
  const unchanged = `The ${NAME[from]} connection is unchanged.`;
  const ids = {
    clientId: source.client_id,
    tenantId: source.external_tenant_id,
    applicationId: source.application_id,
  };
  const existing = await connectionsOf(supabase, ids);
  if (!existing) return WARNINGS_UNKNOWN;
  const partner = existing.find((r) => r.provider === target) ?? null;
  if (partner && partner.status !== "disabled")
    return {
      ok: false,
      error: `${NAME[target]} is already connected with this application.`,
      field: "sourceId",
    };
  // GR-10: the same secret holds the permission, so the application gets no second service.
  const known = parsePermissionCheck(source.permission_check);
  if (known?.result === "write")
    return {
      ok: false,
      error: `${writePermissionMessage(known.write)} Azure was not connected with the same secret. Synchronize Microsoft Graph after removing it, then try again.`,
    };
  if (target === "microsoft_graph") {
    if (!v.wholeTenant)
      return {
        ok: false,
        error: "Confirm that the whole tenant may be read and shown for this client",
        field: "wholeTenant",
      };
    const checked = await warningsFor(supabase, {
      clientId: source.client_id,
      organizationId: source.organization_id,
      tenantId: source.external_tenant_id,
      userId: user.id,
    });
    if (!checked) return WARNINGS_UNKNOWN;
    if (checked.connected) return { ok: false, error: OTHER_GRAPH_CONNECTION };
    const { warnings } = checked;
    if (warnings.some((w) => !v.confirmed.includes(w.code)))
      return { ok: false, error: "Confirm the points below to continue.", confirm: warnings };
  }

  const stored = await loadShareableCredential(source.id, user.id, live.sessionId);
  if (!stored.ok)
    return stored.reason === "session"
      ? SESSION_ENDED
      : {
          ok: false,
          error:
            stored.reason === "not_allowed"
              ? NOT_MANAGEABLE
              : stored.reason === "none"
                ? `The ${NAME[from]} connection holds no secret. Replace its secret first.`
                : `The stored secret could not be read. ${unchanged}`,
        };
  const credentials = {
    tenantId: source.external_tenant_id,
    clientId: source.application_id,
    clientSecret: stored.clientSecret,
  };
  /**
   * A new secret is advised only when Microsoft named the secret as the reason. These sentences
   * replace the shared ones, whose "here" means the connection that holds the secret.
   */
  const refused = (message: string, failure?: Parameters<typeof failedCheckHealth>[1]): Failure => {
    const reason = signInReason(message);
    const replace = `Replace the secret of the ${NAME[from]} connection first, then add ${NAME[target]}.`;
    const secret =
      reason === "secret_expired"
        ? `The stored client secret has expired (AADSTS7000222). Create a new one in Microsoft Entra. ${replace}`
        : reason === "secret_rejected"
          ? `Microsoft Entra ID rejected the stored client secret. ${replace}`
          : null;
    const cause =
      reason === "credential_rejected"
        ? " Possible cause: the secret expired or was deleted. Check it in Microsoft Entra before you replace it."
        : "";
    const health = failure && {
      ...failedCheckHealth(target === "azure" ? "azure" : "graph", failure),
      ...(secret ? { detail: secret } : {}),
    };
    return {
      ok: false,
      ...(health ? { health: target === "azure" ? { azure: health } : { graph: health } } : {}),
      error: secret ?? `${message} ${NAME[target]} was not connected. ${unchanged}${cause}`,
    };
  };
  const store = () =>
    share(supabase, {
      sourceId: source.id,
      stored,
      target,
      targetId: partner?.id ?? randomUUID(),
      displayName: v.displayName,
    });

  if (target === "azure") {
    const access = await checkAzureAccess(credentials, { probe: true });
    if (!access.ok) return refused(access.message, access);
    const added = await store();
    if (!added.ok) return added;
    return { ok: true, azure: await azureSide(supabase, user.id, added.id, access, v.startSync) };
  }
  const access = await checkGraphAccess(credentials);
  if (!access.ok) {
    if (partner && access.permissions)
      await recordPermissionCheck(partner.id, user.id, access.permissions);
    return refused(access.message, access);
  }
  // GR-10: a write permission once found counts until a check shows that it is gone.
  const earlier = parsePermissionCheck(partner?.permission_check);
  if (earlier?.result === "write" && access.permissions.result === "not_checked")
    return refused(
      `${writePermissionMessage(earlier.write)} Whether that changed could not be checked now: the check needs Application.Read.All with admin consent.`,
    );
  const added = await store();
  if (!added.ok) return added;
  return { ok: true, graph: await graphSide(supabase, user.id, added.id, access, v.startSync) };
}

/**
 * Replaces the secret of both connections of one application, or of neither. The secret belongs
 * to the application, so one accepted sign-in proves it for both; a missing permission or an
 * outage of one service does not keep the other on an old secret. When a service rejects the
 * secret, or neither could confirm it, nothing changes.
 */
export async function replaceSharedSecret(input: ReplaceSecretInput): Promise<SharedReplaceResult> {
  const parsed = replaceSecretSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form" };
  const v = parsed.data;
  const { supabase, user } = await authed("/app/connections");
  if (!(await hasRecentMfa(supabase))) return STEP_UP_RESULT;
  if (!(await getLiveSession(supabase))) return SESSION_ENDED;
  if (await rateLimited(supabase)) return RATE_LIMITED_RESULT;
  const conn = await manageable(supabase, v.connectionId);
  const provider = conn && asProvider(conn.provider);
  if (
    !conn ||
    !provider ||
    conn.auth_method !== "service_principal" ||
    !conn.external_tenant_id ||
    !conn.application_id
  )
    return { ok: false, error: "You cannot change the credentials of this connection." };
  const partner = (
    await connectionsOf(supabase, {
      clientId: conn.client_id,
      tenantId: conn.external_tenant_id,
      applicationId: conn.application_id,
    })
  )?.find((r) => r.provider === other(provider));
  if (!partner || partner.status === "disabled")
    return { ok: false, error: SHARED_CREDENTIAL_ERROR };
  const [azureId, graphId] = provider === "azure" ? [conn.id, partner.id] : [partner.id, conn.id];

  const credentials = {
    tenantId: conn.external_tenant_id,
    clientId: conn.application_id,
    clientSecret: v.clientSecret,
  };
  const [azure, graph] = await Promise.all([
    checkAzureAccess(credentials),
    checkGraphAccess(credentials),
  ]);
  const unchanged = "The previous secret is unchanged for both.";
  const checks = [
    { service: "azure", name: NAME.azure, check: azure },
    { service: "graph", name: NAME.microsoft_graph, check: graph },
  ] as const;
  const failures = checks.flatMap(({ check, ...c }) => (check.ok ? [] : [{ ...c, check }]));
  const health = Object.fromEntries(
    failures.map((f) => [f.service, failedCheckHealth(f.service, f.check)]),
  ) as NonNullable<Failure["health"]>;
  const rejected = failures.filter((f) => f.check.signIn === "rejected").map((f) => f.name);
  if (rejected.length > 0) {
    const accepted = checks.filter((c) => c.check.ok || c.check.signIn === "accepted");
    return {
      ok: false,
      error: `Microsoft rejected the sign-in for ${rejected.join(" and ")}${
        accepted.length > 0 ? ` and accepted it for ${accepted[0]!.name}` : ""
      }. ${unchanged}`,
      health,
    };
  }
  if (failures.filter((f) => f.check.signIn === "unknown").length === 2)
    return {
      ok: false,
      error: `Microsoft could not confirm the new secret now. ${unchanged} Try again in a few minutes.`,
      health,
    };

  let error;
  try {
    const own = sealedArgs(conn.id, v.clientSecret);
    const copy = sealedArgs(partner.id, v.clientSecret);
    ({ error } = await supabase.rpc("replace_shared_credential", {
      p_connection_id: conn.id,
      // As read before the check: a secret stored since then is not overwritten.
      p_updated_at: conn.credential_updated_at!,
      p_key_version: own.version,
      p_iv: own.iv,
      p_auth_tag: own.tag,
      p_ciphertext: own.ciphertext,
      p_other_id: partner.id,
      p_other_updated_at: partner.credential_updated_at!,
      p_other_key_version: copy.version,
      p_other_iv: copy.iv,
      p_other_auth_tag: copy.tag,
      p_other_ciphertext: copy.ciphertext,
      p_expires_at: expiresAt(v.secretExpiresOn),
    }));
  } catch {
    return { ok: false, error: `${NOT_STORED} ${unchanged}` };
  }
  if (isStepUpError(error)) return STEP_UP_RESULT;
  if (error)
    return {
      ok: false,
      error:
        error.code === "42501"
          ? "You cannot change the credentials of this connection."
          : error.code === SHARED_CREDENTIAL_CODE
            ? SHARED_CREDENTIAL_ERROR
            : `${NOT_STORED} ${unchanged}`,
    };
  if (graph.ok) await recordGraphCheck(graphId, user.id, graph);
  else if (graph.permissions) await recordPermissionCheck(graphId, user.id, graph.permissions);
  return {
    ok: true,
    azure: {
      problem: azure.ok ? null : failedCheckHealth("azure", azure),
      ...(azure.ok
        ? await afterAzureCheck(supabase, azureId, user.id, azure.subscriptions)
        : { syncQueued: await queueSync(supabase, azureId) }),
    },
    graph: {
      problem: graph.ok ? null : failedCheckHealth("graph", graph),
      syncQueued: await queueSync(supabase, graphId),
    },
  };
}
