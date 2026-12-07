import "server-only";
import type { ConnectionCheck } from "@/lib/cloud/providers/azure/probes";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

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
