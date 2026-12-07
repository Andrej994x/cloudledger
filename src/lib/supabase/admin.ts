import "server-only";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabasePublicEnv } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import type { Database } from "@/types/database";

/**
 * PRIVILEGED client using the Supabase secret key. It bypasses RLS.
 *
 * Allowed call sites (each must re-validate tenant scope itself):
 *   - credential storage / retrieval for cloud connections (src/lib/cloud/connections)
 *   - the synchronization worker (src/lib/sync)
 *   - authenticated demo workspace provisioning (src/server/demo-workspace.ts)
 * ESLint forbids importing this module from UI components.
 */
export function createAdminClient(
  global: { headers?: Record<string, string>; fetch?: typeof fetch } = {},
): SupabaseClient<Database> {
  const env = supabasePublicEnv();
  return createSupabaseClient<Database>(env.supabaseUrl, serverEnv().SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global,
  });
}

/**
 * Privileged client for the writes of ONE claimed sync job. Every request carries the job's
 * lease (`<job id>:<claim generation>`); the database rejects the writes once the lease is
 * stale or the job's connection was disabled (see migration 20261207000100_sync_job_fencing).
 */
export function createSyncLeaseClient(lease: string, fetchImpl?: typeof fetch) {
  return createAdminClient({
    headers: { "x-cloudledger-lease": lease },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}
