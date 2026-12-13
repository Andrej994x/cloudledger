import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeDbCode } from "@/lib/errors/safe";
import type { Database } from "@/types/database";

/**
 * Development-only scoped worker mode (`pnpm worker --scope-connection <id>`, C1 manual
 * acceptance). The worker then claims, recovers and retries only that connection's jobs and
 * delivers only its organization's emails; the global housekeeping (scheduled syncs for every
 * connection, retention, profile-picture sweep, outbox clean-up) does not run. The database
 * side is `supabase/migrations/20261222000600_c1_scoped_worker.sql`; the refusal to run outside
 * a developer machine is `scopedWorkerEnvironment` in `./worker-runtime`.
 */

type Db = SupabaseClient<Database>;

export class WorkerScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerScopeError";
  }
}

export interface WorkerScope {
  connectionId: string;
  connectionName: string;
  connectionStatus: string;
  organizationId: string;
  organizationName: string;
}

/**
 * Looks the scoped connection up and refuses (fail closed) when it does not exist, cannot be
 * read, is synthetic or not Azure, or shares its client or organization with another
 * connection. A scoped job runs the normal engine, which also writes client- and
 * organization-wide records (recommendations, budget alerts); only a connection alone in its
 * client and organization keeps those writes within its own data (CX-C1-SW-01). The database
 * functions apply the same rule. Nothing is written.
 */
export async function resolveWorkerScope(db: Db, connectionId: string): Promise<WorkerScope> {
  const { data, error } = await db
    .from("cloud_connections")
    .select(
      "id, display_name, status, provider, is_synthetic, auth_method, organization_id, client_id",
    )
    .eq("id", connectionId)
    .maybeSingle();
  if (error)
    throw new WorkerScopeError(
      `The scoped connection could not be read (database error ${safeDbCode(error)})`,
    );
  if (!data) throw new WorkerScopeError("The scoped connection does not exist");
  if (data.is_synthetic || data.auth_method === "synthetic")
    throw new WorkerScopeError("The scoped connection is synthetic and is never synchronized");
  if (data.provider !== "azure")
    throw new WorkerScopeError("The scoped connection is not an Azure connection");
  const siblings = await db
    .from("cloud_connections")
    .select("id")
    .neq("id", data.id)
    .or(`client_id.eq.${data.client_id},organization_id.eq.${data.organization_id}`)
    .limit(1);
  if (siblings.error)
    throw new WorkerScopeError(
      `The scoped connection's organization could not be checked (database error ${safeDbCode(siblings.error)})`,
    );
  if ((siblings.data ?? []).length > 0)
    throw new WorkerScopeError(
      "The scoped connection must be the only connection in its client and organization",
    );
  const org = await db
    .from("organizations")
    .select("name")
    .eq("id", data.organization_id)
    .maybeSingle();
  if (org.error || !org.data)
    throw new WorkerScopeError("The scoped connection's organization could not be read");
  return {
    connectionId: data.id,
    connectionName: data.display_name,
    connectionStatus: data.status,
    organizationId: data.organization_id,
    organizationName: org.data.name,
  };
}

/**
 * Maintenance in scoped mode: stale-job recovery and the retry-obligation reconciler, both for
 * the scoped connection only. Scheduled syncs, retention and the profile-picture sweep are
 * global housekeeping and do not run.
 */
export async function runScopedMaintenance(
  db: Db,
  connectionId: string,
  log: (m: string) => void = () => {},
) {
  const recovered = await db.rpc("recover_stale_sync_jobs_scoped", {
    p_connection_id: connectionId,
    p_stale_seconds: 600,
  });
  if (recovered.error)
    log(`recover_stale_sync_jobs_scoped failed (${safeDbCode(recovered.error)})`);
  else if (recovered.data) log(`recovered ${recovered.data} stale job(s)`);
  const followUps = await db.rpc("schedule_pending_sync_follow_ups_scoped", {
    p_connection_id: connectionId,
    p_limit: 100,
  });
  if (followUps.error)
    log(`schedule_pending_sync_follow_ups_scoped failed (${safeDbCode(followUps.error)})`);
  else if (followUps.data) log(`queued ${followUps.data} pending follow-up job(s)`);
}

export interface ScopedPreflight {
  /** Queued and running jobs of the scoped connection, oldest first. */
  scopedJobs: { kind: string; trigger: string; status: string; runAfter: string }[];
  /** Queued or running jobs of other connections: left untouched in scoped mode. */
  otherActiveJobs: number;
}

/** Read-only report for `--preflight`: what a scoped run would work on, and what it leaves. */
export async function scopedPreflight(db: Db, scope: WorkerScope): Promise<ScopedPreflight> {
  const own = await db
    .from("sync_jobs")
    .select("kind, trigger, status, run_after")
    .eq("connection_id", scope.connectionId)
    .in("status", ["queued", "running"])
    .order("run_after");
  if (own.error)
    throw new WorkerScopeError(
      `Reading the queue failed (database error ${safeDbCode(own.error)})`,
    );
  const others = await db
    .from("sync_jobs")
    .select("id", { count: "exact", head: true })
    .neq("connection_id", scope.connectionId)
    .in("status", ["queued", "running"]);
  if (others.error)
    throw new WorkerScopeError(
      `Reading the queue failed (database error ${safeDbCode(others.error)})`,
    );
  return {
    scopedJobs: (own.data ?? []).map((j) => ({
      kind: j.kind,
      trigger: j.trigger,
      status: j.status,
      runAfter: j.run_after,
    })),
    otherActiveJobs: others.count ?? 0,
  };
}
