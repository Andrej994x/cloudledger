import "server-only";
import { ProviderReadError } from "@/lib/cloud/contract";
import { GraphAuthError, graphTokenProvider } from "@/lib/cloud/providers/graph/auth";
import { notChecked } from "@/lib/cloud/providers/graph/permissions";
import { GraphReadClient, type GraphReader } from "@/lib/cloud/providers/graph/reader";
import { GraphTransport } from "@/lib/cloud/providers/graph/transport";
import {
  CAPABILITY_OF_TYPE,
  CONSENT_ROLES,
  DIRECTORY_LABEL,
  DIRECTORY_OBJECT_TYPES,
  DIRECTORY_PERMISSION,
  writePermissionMessage,
  type DirectoryCapabilities,
  type PermissionCheck,
} from "@/lib/domain/directory";
import type { CapabilityStatus } from "@/lib/domain/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SignIn } from "@/server/azure-access";
import type { Json } from "@/types/database";

export type GraphAccessCheck =
  | { ok: true; sources: DirectoryCapabilities; permissions: PermissionCheck }
  | {
      ok: false;
      reason: "tenant" | "application" | "secret" | "permission" | "other";
      message: string;
      signIn: SignIn;
      /** The check that found a write permission, so a stored connection can remember it. */
      permissions?: PermissionCheck;
    };

/**
 * Checks an application before anything is stored (plan 3.4, steps 6 to 8): a token for exactly
 * the given tenant, the application's own permissions, and one row of each list. At least one
 * list must be readable, and a permission that allows changes refuses the connection (GR-10).
 * The secret lives in memory for this call only, and no message carries provider text.
 */
export async function checkGraphAccess(
  input: { tenantId: string; clientId: string; clientSecret: string },
  reader: GraphReader = new GraphReadClient(
    new GraphTransport(graphTokenProvider(input), { maxRetries: 1, timeoutMs: 20_000 }),
  ),
): Promise<GraphAccessCheck> {
  const now = new Date();
  const checkedAt = now.toISOString();
  try {
    let permissions: PermissionCheck;
    try {
      permissions = await reader.checkPermissions(input.clientId, now);
    } catch (e) {
      if (e instanceof GraphAuthError || isRejectedToken(e)) throw e;
      permissions = notChecked(checkedAt);
    }
    if (permissions.result === "write")
      return {
        ok: false,
        reason: "permission",
        message: writePermissionMessage(permissions.write),
        signIn: "accepted",
        permissions,
      };

    const entries = await Promise.all(
      DIRECTORY_OBJECT_TYPES.map(async (type) => {
        const base = { checkedAt, source: "connection_check" as const };
        let status: CapabilityStatus;
        try {
          await reader.probe(type);
          status = { ...base, status: "available" };
        } catch (e) {
          if (e instanceof GraphAuthError || isRejectedToken(e)) throw e;
          const denied =
            e instanceof ProviderReadError && e.capabilityStatus === "missing_permission";
          status = {
            ...base,
            status: denied ? "missing_permission" : "error",
            message: denied
              ? `Microsoft refused access. ${DIRECTORY_LABEL[type]} need ${DIRECTORY_PERMISSION[type]} as an application permission with admin consent.`
              : e instanceof ProviderReadError
                ? e.message
                : "The check failed.",
          };
        }
        return [CAPABILITY_OF_TYPE[type], status] as const;
      }),
    );
    const statuses = entries.map(([, s]) => s);
    if (!statuses.some((s) => s.status === "available")) {
      const denied = statuses.every((s) => s.status === "missing_permission");
      return {
        ok: false,
        reason: denied ? "permission" : "other",
        signIn: "accepted",
        message: denied
          ? `Signed in, but Microsoft refused all four lists. Add ${[...new Set(Object.values(DIRECTORY_PERMISSION))].join(", ")} as application permissions and let a ${CONSENT_ROLES} grant admin consent. A new consent can take a few minutes.`
          : "Signed in, but no list could be read. Try again in a few minutes.",
      };
    }
    return {
      ok: true,
      sources: Object.fromEntries(entries) as DirectoryCapabilities,
      permissions,
    };
  } catch (e) {
    if (e instanceof GraphAuthError)
      return {
        ok: false,
        reason:
          e.reason === "tenant_not_found"
            ? "tenant"
            : e.reason === "application_not_found" || e.reason === "application_disabled"
              ? "application"
              : e.reason === "secret_expired" || e.reason === "secret_rejected"
                ? "secret"
                : "other",
        message: e.message,
        signIn: e.permanent ? "rejected" : "unknown",
      };
    if (isRejectedToken(e))
      return {
        ok: false,
        reason: "other",
        signIn: "unknown",
        message: "Microsoft Graph rejected the application's sign-in. Try again in a few minutes.",
      };
    return {
      ok: false,
      reason: "other",
      message: "Microsoft Graph could not be reached.",
      signIn: "unknown",
    };
  }
}

function isRejectedToken(e: unknown): boolean {
  return e instanceof ProviderReadError && (e as { status?: unknown }).status === 401;
}

/**
 * Stores what the check found on a connection the actor may manage (re-checked by the database).
 * Not fatal when it fails: the first synchronization records the same facts.
 */
export async function recordGraphCheck(
  connectionId: string,
  actor: string,
  check: Extract<GraphAccessCheck, { ok: true }>,
): Promise<void> {
  try {
    const admin = createAdminClient();
    await admin.rpc("record_connection_check", {
      p_connection_id: connectionId,
      p_actor: actor,
      p_capabilities: check.sources as unknown as Json,
    });
  } catch {
    // Shown as not checked until the first synchronization.
  }
  await recordPermissionCheck(connectionId, actor, check.permissions);
}

/** The database keeps an earlier write finding when this check could not be made (GR-10). */
export async function recordPermissionCheck(
  connectionId: string,
  actor: string,
  check: PermissionCheck,
): Promise<void> {
  try {
    await createAdminClient().rpc("record_permission_check", {
      p_connection_id: connectionId,
      p_actor: actor,
      p_check: check as unknown as Json,
    });
  } catch {
    // The next synchronization repeats the check before it reads anything.
  }
}
