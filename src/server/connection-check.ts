import "server-only";
import type { ConnectionCheck } from "@/lib/cloud/providers/azure/probes";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import type { AccessCheck } from "@/server/azure-access";
import { queueSync, type UserDb } from "@/server/connection-guards";

/**
 * Stores the connect-time capability check (G-02). Kept out of `"use server"` files so it is
 * never exposed as a callable Server Action. The secret-key client is used because the
 * function is service-role only; the database re-checks, with the connection row locked, that
 * `actor` may still manage the connection, and validates every entry. Failing to store it is
 * not fatal: the first synchronization records the same capabilities.
 */
export async function recordConnectionCheck(
  connectionId: string,
  actor: string,
  capabilities: ConnectionCheck | undefined,
): Promise<boolean> {
  if (!capabilities) return false;
  try {
    const { error } = await createAdminClient().rpc("record_connection_check", {
      p_connection_id: connectionId,
      p_actor: actor,
      p_capabilities: capabilities as unknown as Json,
    });
    return !error;
  } catch {
    return false;
  }
}

type Found = Extract<AccessCheck, { ok: true }>["subscriptions"];

/** What a connection needs after Azure accepted its credential. */
export interface AfterAzureCheck {
  /** `choose`: subscriptions wait for a choice. `look`: none is known yet. `sync`: it goes on. */
  next: "choose" | "look" | "sync";
  /** The job that follows without a choice is queued. */
  syncQueued: boolean;
}

/**
 * Stores the subscriptions Azure returned. A new one waits until somebody chooses it, so no data
 * of a new connection is collected yet; a connection that already has a monitored subscription is
 * synchronized, as before.
 */
export async function afterAzureCheck(
  supabase: UserDb,
  connectionId: string,
  actor: string,
  subscriptions: Found,
  /** False: whoever asked starts the synchronization with a step of its own. */
  startSync = true,
): Promise<AfterAzureCheck> {
  const stored = await recordSubscriptions(connectionId, actor, subscriptions);
  const { data } = await supabase
    .from("cloud_subscriptions")
    .select("id")
    .eq("connection_id", connectionId)
    .eq("is_selected", true)
    .limit(1);
  if (data?.length)
    return { next: "sync", syncQueued: startSync && (await queueSync(supabase, connectionId)) };
  if (subscriptions.length === 0) return { next: "look", syncQueued: false };
  if (stored) return { next: "choose", syncQueued: false };
  // The list could not be stored now. A job reads it again, and only it; where a step follows,
  // that step has the button for it.
  return {
    next: "look",
    syncQueued: startSync && (await queueSync(supabase, connectionId, "validate")),
  };
}

/** Service role only in the database, which checks again that `actor` manages the connection. */
async function recordSubscriptions(connectionId: string, actor: string, subscriptions: Found) {
  try {
    const { error } = await createAdminClient().rpc("record_connection_subscriptions", {
      p_connection_id: connectionId,
      p_actor: actor,
      p_subscriptions: subscriptions.map((s) => ({
        id: s.subscriptionId.toLowerCase(),
        name: s.displayName,
        state: s.state,
        // As Azure named it; the connection's own tenant is never put in its place.
        tenant: s.tenantId?.toLowerCase() ?? null,
      })),
    });
    return !error;
  } catch {
    return false;
  }
}
