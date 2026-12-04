import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AzureAuthError, clientSecretTokenProvider } from "@/lib/cloud/providers/azure/auth";
import { AzureReadClient, type AzureReader } from "@/lib/cloud/providers/azure/client";
import { ArmTransport } from "@/lib/cloud/providers/azure/transport";
import { loadCredential } from "@/lib/encryption/vault";
import { serverEnv } from "@/lib/env/server";
import type { Database, Json, Tables } from "@/types/database";
import { runSyncJob, type SyncOutcome } from "./engine";

/**
 * The background synchronization worker. One process claims queued jobs with
 * `FOR UPDATE SKIP LOCKED` (so several workers can run side by side), keeps a heartbeat
 * while a job runs, records the outcome and periodically:
 *   - recovers jobs whose worker died (stale heartbeat) with exponential back-off,
 *   - enqueues scheduled syncs according to each organization's interval,
 *   - applies the organization's data-retention policy.
 */

type Db = SupabaseClient<Database>;
type Job = Tables<"sync_jobs">;
export type ReaderFactory = (connection: Tables<"cloud_connections">) => Promise<AzureReader>;

export class ConnectionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionConfigError";
  }
}

/** Builds a read-only Azure client from the connection's encrypted credential. */
export const azureReaderFactory: ReaderFactory = async (connection) => {
  if (connection.provider !== "azure") throw new ConnectionConfigError("Unsupported provider");
  const tenantId = connection.external_tenant_id;
  if (!tenantId) throw new ConnectionConfigError("The connection has no directory (tenant) ID");
  let clientId: string;
  let clientSecret: string;
  if (connection.auth_method === "service_principal") {
    const credential = await loadCredential(connection.id);
    if (!credential || !connection.application_id)
      throw new ConnectionConfigError("No credential is stored for this connection");
    clientId = connection.application_id;
    clientSecret = credential.clientSecret;
  } else if (connection.auth_method === "multi_tenant_consent") {
    const env = serverEnv();
    if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET)
      throw new ConnectionConfigError("The multi-tenant application is not configured");
    clientId = env.AZURE_MULTITENANT_CLIENT_ID;
    clientSecret = env.AZURE_MULTITENANT_CLIENT_SECRET;
  } else {
    throw new ConnectionConfigError("Synthetic connections are never synchronized");
  }
  const getToken = clientSecretTokenProvider({ tenantId, clientId, clientSecret });
  return new AzureReadClient(new ArmTransport(getToken));
};

export interface WorkerOptions {
  db: Db;
  workerId: string;
  readerFactory?: ReaderFactory;
  heartbeatMs?: number;
  log?: (message: string) => void;
}

/** Errors that will not go away by retrying (bad credential, missing configuration). */
function isPermanent(e: unknown) {
  return (
    e instanceof ConnectionConfigError ||
    (e instanceof AzureAuthError && e.reason !== "unreachable")
  );
}

/**
 * Claims and runs at most one job. Returns the job id and outcome, or null when the queue
 * was empty.
 */
export async function processNextJob(
  opts: WorkerOptions,
): Promise<{ jobId: string; outcome: SyncOutcome } | null> {
  const { db, workerId } = opts;
  const { data, error } = await db.rpc("claim_sync_job", { p_worker: workerId });
  if (error) throw new Error(`Claiming a job failed: ${error.message}`);
  const job = (data ?? [])[0] as Job | undefined;
  if (!job) return null;

  const heartbeat = setInterval(() => {
    void db
      .from("sync_jobs")
      .update({ heartbeat_at: new Date().toISOString() })
      .eq("id", job.id)
      .eq("locked_by", workerId);
  }, opts.heartbeatMs ?? 30_000);

  let outcome: SyncOutcome;
  let retry = false;
  try {
    const { data: connection, error: connError } = await db
      .from("cloud_connections")
      .select("*")
      .eq("id", job.connection_id)
      .eq("organization_id", job.organization_id)
      .eq("client_id", job.client_id)
      .single();
    if (connError || !connection) throw new ConnectionConfigError("Connection not found");
    const reader = await (opts.readerFactory ?? azureReaderFactory)(connection);
    outcome = await runSyncJob(job, { db, reader, onLog: (_l, m) => opts.log?.(m) });
    // A run that failed before any capability ran (e.g. Azure unreachable) is retried.
    retry =
      outcome.status === "failed" &&
      Object.keys(outcome.capabilityResults).length === 0 &&
      job.attempts < job.max_attempts &&
      !/disabled|synthetic|not found/i.test(outcome.errorSummary ?? "");
  } catch (e) {
    const message =
      e instanceof ConnectionConfigError || e instanceof AzureAuthError
        ? e.message
        : "Unexpected worker error";
    if (!(e instanceof ConnectionConfigError || e instanceof AzureAuthError))
      console.error(`[worker] job ${job.id} crashed`, e);
    outcome = { status: "failed", capabilityResults: {}, stats: {}, errorSummary: message };
    retry = !isPermanent(e) && job.attempts < job.max_attempts;
    if (isPermanent(e))
      await db
        .from("cloud_connections")
        .update({ status: "error", status_message: message })
        .eq("id", job.connection_id)
        .eq("organization_id", job.organization_id);
  } finally {
    clearInterval(heartbeat);
  }

  const now = new Date();
  const update = retry
    ? {
        status: "queued",
        run_after: new Date(
          now.getTime() + Math.min(3600, 60 * 2 ** job.attempts) * 1000,
        ).toISOString(),
        locked_by: null,
        locked_at: null,
        error_summary: outcome.errorSummary,
        stage: "retry scheduled",
      }
    : {
        status: outcome.status,
        finished_at: now.toISOString(),
        progress: 100,
        stage: "finished",
        locked_by: null,
        locked_at: null,
        capability_results: outcome.capabilityResults as Json as NonNullable<Json>,
        stats: outcome.stats as NonNullable<Json>,
        error_summary: outcome.errorSummary?.slice(0, 2000) ?? null,
      };
  const { error: finishError } = await db
    .from("sync_jobs")
    .update(update)
    .eq("id", job.id)
    .eq("locked_by", workerId);
  if (finishError) throw new Error(`Recording the job result failed: ${finishError.message}`);
  return { jobId: job.id, outcome };
}

/** Periodic maintenance; each step is independent and failures are only logged. */
export async function runMaintenance(db: Db, log: (m: string) => void = () => {}) {
  const recovered = await db.rpc("recover_stale_sync_jobs", { p_stale_seconds: 600 });
  if (recovered.error) log(`recover_stale_sync_jobs failed: ${recovered.error.message}`);
  else if (recovered.data) log(`recovered ${recovered.data} stale job(s)`);
  const enqueued = await db.rpc("enqueue_scheduled_syncs");
  if (enqueued.error) log(`enqueue_scheduled_syncs failed: ${enqueued.error.message}`);
  else if (enqueued.data) log(`enqueued ${enqueued.data} scheduled sync(s)`);
  const retention = await db.rpc("apply_retention");
  if (retention.error) log(`apply_retention failed: ${retention.error.message}`);
}
