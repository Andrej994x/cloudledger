import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeDbCode, safeErrorName } from "@/lib/errors/safe";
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

/**
 * What a scoped refusal may print (F-240, CX-VREM-F-04): a `WorkerScopeError` carries a message
 * written for the operator; any other error is reduced to its type name, because its message
 * may echo a URL, key or response body.
 */
export function refusalError(e: unknown): Error {
  return e instanceof WorkerScopeError ? e : new Error(safeErrorName(e));
}

export interface WorkerScope {
  connectionId: string;
  connectionName: string;
  connectionStatus: string;
  organizationId: string;
  organizationName: string;
  clientId: string;
  provider: "azure" | "microsoft_graph";
  /** What happens with a subscription found later: `ask` waits for a choice, `include` reads it. */
  newSubscriptions: string;
}

/**
 * Looks the scoped connection up and refuses (fail closed) when it does not exist, cannot be
 * read, is synthetic or of an unknown provider, or fails the database's scope check. An Azure
 * connection must be the only one of its provider in its client and organization, and the
 * organization's audit trail must show no other one ever created or deleted there: an Azure job
 * also writes client- and organization-wide records (recommendations, budget alerts), and these
 * rules keep those writes within data that came from this connection (CX-C1-SW-01,
 * CX-C1-SW-R1-02). A Microsoft Graph connection may stand beside others, because its job writes
 * only rows of its own connection (enforced by the database); its own creation must be on record.
 * Nothing is written.
 */
export async function resolveWorkerScope(db: Db, connectionId: string): Promise<WorkerScope> {
  const { data, error } = await db
    .from("cloud_connections")
    .select(
      "id, display_name, status, provider, is_synthetic, auth_method, organization_id, client_id, new_subscriptions",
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
  const provider = data.provider;
  if (provider !== "azure" && provider !== "microsoft_graph")
    throw new WorkerScopeError(
      "The scoped connection is neither an Azure nor a Microsoft Graph connection",
    );
  // The database decides the remaining rules (sole connection, connection history), the
  // same check every scoped function makes. Read-only.
  const check = await db.rpc("check_worker_scope", { p_connection_id: data.id });
  if (check.error)
    throw new WorkerScopeError(
      check.error.code === "55000"
        ? check.error.message.replace(/^scoped worker: /, "")
        : `The scope could not be checked (database error ${safeDbCode(check.error)})`,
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
    clientId: data.client_id,
    provider,
    newSubscriptions: data.new_subscriptions,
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
