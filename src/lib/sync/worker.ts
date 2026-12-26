import "server-only";
import type postgres from "postgres";
import { scopedWorkerEnvironment } from "./worker-runtime";
import { resolveWorkerScope, type WorkerScope } from "./scoped-worker";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AzureAuthError, clientSecretTokenProvider } from "@/lib/cloud/providers/azure/auth";
import { AzureReadClient, type AzureReader } from "@/lib/cloud/providers/azure/client";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import {
  ArmTransport,
  SubscriptionListTransport,
  type TransportOptions,
} from "@/lib/cloud/providers/azure/transport";
import { AVATAR_BUCKET } from "@/lib/account/avatar";
import { sweepOrphanAvatars } from "@/lib/account/avatar-cleanup";
import { loadCredential } from "@/lib/encryption/vault";
import { safeDbCode, safeErrorName } from "@/lib/errors/safe";
import { serverEnv } from "@/lib/env/server";
import type { Database, Json, Tables } from "@/types/database";
import { GraphAuthError } from "@/lib/cloud/providers/graph/auth";
import { ConnectionConfigError } from "./connection-errors";
import {
  graphReaderFactory,
  singleAttemptGraphReaderFactory,
  type GraphReaderFactory,
} from "./graph-reader";
import { runIdentityJob } from "./identity-engine";
import {
  ConnectionDisabledError,
  fenceErrorFromDb,
  isFenceError,
  LeaseLostError,
  runSyncJob,
  type SyncOutcome,
} from "./engine";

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
/**
 * Version of what this worker writes (V1 product contract, CBD-28). The database refuses claims
 * from any other version, so a worker built before the V1 migration cannot write retired data, and
 * one built before the C2–C6 migration (contract 2) cannot claim jobs whose kinds it does not know.
 * Contract 4 knows Microsoft Graph connections; a contract 3 worker would hand them to the Azure
 * reader, so the database refuses it from the Graph migration on. Contract 5 stores the tenant of a
 * subscription and leaves the choice of a new one to the database (20261226000100).
 */
export const WORKER_CONTRACT = 5;

export type ReaderFactory = (connection: Tables<"cloud_connections">) => Promise<AzureReader>;

export { ConnectionConfigError };

/**
 * How the reader reaches Microsoft. Production uses the defaults (Microsoft Entra ID and
 * Azure Resource Manager). The isolated test fixture (tests/isolated) replaces only the token
 * source and the transport's fetch; credential loading, decryption and checks stay the same.
 */
export interface AzureReaderOptions {
  maxRetries?: number;
  tokenProvider?: typeof clientSecretTokenProvider;
  transport?: Omit<TransportOptions, "maxRetries">;
  /** The reader can send one GET of the subscription list and nothing else. */
  subscriptionListOnly?: boolean;
}

export function createAzureReaderFactory(opts: AzureReaderOptions = {}): ReaderFactory {
  return (connection) => buildAzureReader(connection, opts);
}

/** Builds a read-only Azure client from the connection's encrypted credential. */
export const azureReaderFactory: ReaderFactory = createAzureReaderFactory();
// Opt in through processNextJob({ readerFactory: singleAttemptAzureReaderFactory, ... }).
// One attempt per ARM request. Claim count and job scheduling are separate controls.
export const singleAttemptAzureReaderFactory: ReaderFactory = createAzureReaderFactory({
  maxRetries: 0,
});
/** For `--subscriptions-only`: one GET of the subscription list, everything else is blocked. */
export const subscriptionListReaderFactory: ReaderFactory = createAzureReaderFactory({
  subscriptionListOnly: true,
});

async function buildAzureReader(connection: Tables<"cloud_connections">, opts: AzureReaderOptions) {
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
    // F-155: only a tenant verified from a Microsoft identity is ever read.
    if (!connection.consent_verified_at)
      throw new ConnectionConfigError(
        "The Azure tenant of this connection was never verified. Connect the tenant again.",
      );
    const env = serverEnv();
    if (!env.AZURE_MULTITENANT_CLIENT_ID || !env.AZURE_MULTITENANT_CLIENT_SECRET)
      throw new ConnectionConfigError("The multi-tenant application is not configured");
    clientId = env.AZURE_MULTITENANT_CLIENT_ID;
    clientSecret = env.AZURE_MULTITENANT_CLIENT_SECRET;
  } else {
    throw new ConnectionConfigError("Synthetic connections are never synchronized");
  }
  const getToken = (opts.tokenProvider ?? clientSecretTokenProvider)({
    tenantId,
    clientId,
    clientSecret,
  });
  return new AzureReadClient(
    opts.subscriptionListOnly
      ? new SubscriptionListTransport(getToken, opts.transport)
      : new ArmTransport(getToken, { ...opts.transport, maxRetries: opts.maxRetries }),
  );
}

/**
 * Builds the client used for every write of one claimed job. It must send the lease as the
 * `x-cloudledger-lease` header and use the given fetch (which detects a rejected lease).
 * Production: `createSyncLeaseClient` from `@/lib/supabase/admin`.
 */
export type LeaseClientFactory = (lease: string, fetchImpl: typeof fetch) => Db;

export interface WorkerOptions {
  /** Privileged client WITHOUT a lease: claiming jobs and maintenance only. */
  db: Db;
  /** Client for the job's own reads and writes, fenced by its lease. */
  leaseClient: LeaseClientFactory;
  workerId: string;
  readerFactory?: ReaderFactory;
  /** The same for Microsoft Graph connections. */
  graphReaderFactory?: GraphReaderFactory;
  heartbeatMs?: number;
  log?: (message: string) => void;
  /**
   * Development-only scoped mode (`./scoped-worker`): claim only this connection's jobs.
   * Absent in normal operation, where any queued job may be claimed.
   */
  scopeConnectionId?: string;
  /**
   * Development-only organization mode (`./organization-worker`): how the next job is claimed.
   * Absent in normal operation. The claimed job then runs exactly as any other.
   */
  claim?: () => Promise<Job | null>;
}

export interface JobRunResult {
  jobId: string;
  outcome: SyncOutcome;
  /**
   * False when the job's lease was lost (recovered and possibly re-claimed by another worker):
   * nothing was recorded and the job belongs to its new owner.
   */
  recorded: boolean;
}

/**
 * Errors that will not go away by retrying (bad credential, missing configuration). Only a
 * definitive rejection by Microsoft Entra ID counts; an unclassified sign-in failure is
 * retried like an unreachable one (CX-B3-02).
 */
function isPermanent(e: unknown) {
  return (
    e instanceof ConnectionConfigError ||
    (e instanceof AzureAuthError &&
      (e.reason === "invalid_credentials" || e.reason === "tenant_not_found")) ||
    (e instanceof GraphAuthError && e.permanent)
  );
}

/** Errors whose message CloudLedger wrote for the reader. */
function isConfigurationError(e: unknown): e is Error {
  return (
    e instanceof ConnectionConfigError || e instanceof AzureAuthError || e instanceof GraphAuthError
  );
}

/**
 * A fetch that aborts `controller` with the fence error as soon as the database rejects a
 * write of this job's lease, so the engine stops at its next checkpoint instead of carrying on
 * with Azure reads whose results can no longer be stored.
 */
function fencedFetch(controller: AbortController): typeof fetch {
  return async (input, init) => {
    const res = await fetch(input, init);
    if (!res.ok && (res.status === 409 || res.status === 410) && !controller.signal.aborted) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as { code?: string } | null;
      const fence = fenceErrorFromDb(body);
      if (fence) controller.abort(fence);
    }
    return res;
  };
}

/**
 * Sends a heartbeat every `ms` while the job runs. Each beat is awaited before the next is
 * scheduled; a beat that matches no row (the job was recovered or re-claimed) or is rejected
 * by the fence aborts the run. Transient failures are logged and retried at the next beat.
 */
function startHeartbeat(
  db: Db,
  job: Job,
  ms: number,
  controller: AbortController,
  log: (m: string) => void,
) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inflight: Promise<void> = Promise.resolve();
  const beat = async () => {
    const { data, error } = await db
      .from("sync_jobs")
      .update({ heartbeat_at: new Date().toISOString() })
      .eq("id", job.id)
      .eq("claim_generation", job.claim_generation)
      .eq("status", "running")
      .select("id");
    if (controller.signal.aborted) return;
    const fence = fenceErrorFromDb(error);
    if (fence) controller.abort(fence);
    else if (error) log(`heartbeat for job ${job.id} failed; retrying at the next interval`);
    else if (!data?.length) controller.abort(new LeaseLostError());
  };
  const schedule = () => {
    if (stopped || controller.signal.aborted) return;
    timer = setTimeout(() => {
      inflight = beat()
        .catch(() => log(`heartbeat for job ${job.id} failed; retrying at the next interval`))
        .finally(schedule);
    }, ms);
  };
  schedule();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await inflight;
    },
  };
}

interface ControlledJob {
  kind: string;
  triggers: readonly string[];
  label: string;
}

/**
 * The one job a controlled run may execute, by provider. A new Graph connection's first read is
 * queued when it is connected (trigger `initial`); an Azure run is always asked for by hand.
 */
const CONTROLLED_JOB: Record<WorkerScope["provider"], ControlledJob> = {
  azure: { kind: "full", triggers: ["manual"], label: "manual Full Sync" },
  microsoft_graph: {
    kind: "identity",
    triggers: ["initial", "manual"],
    label: "Microsoft Graph synchronization",
  },
};

/** The exact organization and client a controlled read of the subscription list is approved for. */
export interface SubscriptionListScope {
  organizationId: string;
  clientId: string;
}

const CONTROLLED_LIST_JOB: ControlledJob = {
  kind: "validate",
  triggers: ["manual"],
  label: "manual check of the subscription list",
};

/**
 * The job a controlled run accepts. A read of the subscription list (`list`) is a separate
 * operation, never a step of a synchronization: it takes only its own kind of job, only of an
 * Azure connection in exactly the approved organization and client, and only while subscriptions
 * found later wait for a choice, so the list cannot widen what is monitored.
 */
export function controlledJob(
  scope: WorkerScope,
  list: SubscriptionListScope | undefined,
): ControlledJob {
  if (!list) return CONTROLLED_JOB[scope.provider];
  if (scope.provider !== "azure")
    throw new WorkerDbError("Only an Azure connection has a list of subscriptions");
  if (scope.organizationId !== list.organizationId)
    throw new WorkerDbError("The connection belongs to another organization");
  if (scope.clientId !== list.clientId)
    throw new WorkerDbError("The connection belongs to another client");
  if (scope.newSubscriptions !== "ask")
    throw new WorkerDbError(
      "The connection monitors new subscriptions automatically, so reading the list could change what is monitored",
    );
  return CONTROLLED_LIST_JOB;
}

/** The Azure reader of a controlled run: one attempt per request, or only the list. */
export function controlledReaderFactory(list: SubscriptionListScope | undefined): ReaderFactory {
  return list ? subscriptionListReaderFactory : singleAttemptAzureReaderFactory;
}

// Development acceptance only. Never enter the polling/maintenance loop. The
// existing scoped RPC still owns eligibility, contract checks and lease creation.
export async function processControlledFullSync(
  opts: WorkerOptions & {
    scopeConnectionId: string;
    expectedJobId: string;
    sql: postgres.Sql;
    /** Read only the list of subscriptions, for exactly this organization and client. */
    list?: SubscriptionListScope;
  },
): Promise<JobRunResult> {
  scopedWorkerEnvironment();
  const { sql, scopeConnectionId: scope, expectedJobId: id, workerId } = opts;
  if (
    !sql.options.host.length ||
    sql.options.host.some((host) => !["localhost", "127.0.0.1", "::1"].includes(host))
  )
    throw new WorkerDbError("Controlled claim requires a local database");
  if ((opts.readerFactory || opts.graphReaderFactory) && process.env.NODE_ENV !== "test")
    throw new WorkerDbError("Controlled reads require the single-attempt reader");
  const connection = await resolveWorkerScope(opts.db, scope);
  const { kind, triggers, label } = controlledJob(connection, opts.list);
  const job = await sql.begin(async (tx) => {
    // Hold the intended row so SKIP LOCKED cannot fall through to the due
    // retry. Abort BEFORE committing if a different candidate wins a race.
    const candidates = await tx<{ id: string }[]>`
      select id from public.sync_jobs
      where connection_id=${scope} and organization_id=${connection.organizationId}
        and status='queued' and run_after<=now()
      order by priority,run_after limit 1 for update nowait`;
    if (candidates[0]?.id !== id)
      throw new WorkerDbError(`Expected ${label} is not first in scope`);
    const eligible = await tx`select id from public.sync_jobs where id=${id}
      and kind=${kind} and trigger = any (${triggers as string[]}::text[])
      and attempts=0 and follow_up_of is null`;
    if (!eligible.length) throw new WorkerDbError(`Expected an untouched ${label}`);
    const claimed = await tx<{ job: Job }[]>`select to_jsonb(j) as job
      from public.claim_sync_job_scoped(${workerId},${scope},${WORKER_CONTRACT}) j`;
    const row = claimed[0]?.job;
    if (
      claimed.length !== 1 ||
      !row ||
      row.id !== id ||
      row.connection_id !== scope ||
      row.organization_id !== connection.organizationId ||
      row.client_id !== connection.clientId ||
      !row.scoped ||
      row.kind !== kind ||
      !triggers.includes(row.trigger) ||
      row.attempts !== 1 ||
      row.status !== "running"
    )
      throw new WorkerDbError("Unexpected scoped claim; rolling back");
    return row;
  });
  return runClaimedJob(
    {
      ...opts,
      readerFactory: opts.readerFactory ?? controlledReaderFactory(opts.list),
      graphReaderFactory: opts.graphReaderFactory ?? singleAttemptGraphReaderFactory,
    },
    job,
    true,
  );
}

/**
 * Claims and runs at most one job. Returns the job id and outcome, or null when the queue
 * was empty. Every read and write of the job goes through a client fenced by the job's lease.
 */
export async function processNextJob(opts: WorkerOptions): Promise<JobRunResult | null> {
  if (opts.claim) {
    const claimed = await opts.claim();
    return claimed ? runClaimedJob(opts, claimed, false) : null;
  }
  const { db, workerId } = opts;
  const scope = opts.scopeConnectionId;
  const { data, error } =
    scope === undefined
      ? await db.rpc("claim_sync_job", { p_worker: workerId, p_contract: WORKER_CONTRACT })
      : await db.rpc("claim_sync_job_scoped", {
          p_worker: workerId,
          p_connection_id: scope,
          p_contract: WORKER_CONTRACT,
        });
  if (error) throw new WorkerDbError(`Claiming a job failed (database error ${safeDbCode(error)})`);
  const job = (data ?? [])[0] as Job | undefined;
  if (!job) return null;
  // The database already filters by the scope; a job of another connection here would be a
  // defect, so it is neither run nor finished (stale recovery returns it to the queue).
  if (scope !== undefined && job.connection_id !== scope)
    throw new WorkerDbError(`job ${job.id}: claimed outside the worker's scope; not run`);

  return runClaimedJob(opts, job, false);
}

async function runClaimedJob(
  opts: WorkerOptions,
  job: Job,
  controlled: boolean,
): Promise<JobRunResult> {
  const { db } = opts;
  const log = opts.log ?? (() => {});
  const fence = new AbortController();
  const jobDb = opts.leaseClient(`${job.id}:${job.claim_generation}`, fencedFetch(fence));
  const heartbeat = startHeartbeat(jobDb, job, opts.heartbeatMs ?? 30_000, fence, log);

  let outcome: SyncOutcome;
  let retry = false;
  try {
    const { data: connection, error: connError } = await jobDb
      .from("cloud_connections")
      .select("*")
      .eq("id", job.connection_id)
      .eq("organization_id", job.organization_id)
      .eq("client_id", job.client_id)
      .single();
    if (connError || !connection) throw new ConnectionConfigError("Connection not found");
    if (connection.status === "disabled")
      throw new ConnectionDisabledError("Connection is disabled");
    const common = {
      db: jobDb,
      signal: fence.signal,
      onLog: (_l: string, m: string) => log(m),
    };
    // The provider decides the engine; the two share nothing but the job and its lease.
    outcome =
      connection.provider === "microsoft_graph"
        ? await runIdentityJob(job, {
            ...common,
            reader: await (opts.graphReaderFactory ?? graphReaderFactory)(connection),
          })
        : await runSyncJob(job, {
            ...common,
            // The worker assembles the provider adapter; the engine only sees the contract (G-04).
            provider: new AzureProvider(
              await (opts.readerFactory ?? azureReaderFactory)(connection),
            ),
          });
    // A run that failed before any capability ran (e.g. Azure unreachable) is retried.
    // A credential the identity provider definitively rejected is not (MT-F2).
    retry =
      outcome.status === "failed" &&
      !outcome.permanent &&
      Object.keys(outcome.capabilityResults).length === 0 &&
      job.attempts < job.max_attempts &&
      !/disabled|synthetic|not found/i.test(outcome.errorSummary ?? "");
  } catch (e) {
    // A fence error, or any failure after the fence tripped, means the lease decides.
    const stopReason: unknown = isFenceError(e)
      ? e
      : fence.signal.aborted
        ? fence.signal.reason
        : null;
    if (stopReason instanceof LeaseLostError) {
      log(`job ${job.id}: lease lost (recovered or re-claimed); result discarded`);
      return {
        jobId: job.id,
        outcome: {
          status: "failed",
          capabilityResults: {},
          stats: {},
          errorSummary: "Synchronization lease lost",
        },
        recorded: false,
      };
    }
    if (stopReason instanceof ConnectionDisabledError) {
      outcome = {
        status: "failed",
        capabilityResults: {},
        stats: {},
        errorSummary: "The connection was disabled; synchronization stopped",
      };
      retry = false;
    } else {
      const message = isConfigurationError(e) ? e.message : "Unexpected worker error";
      // Never the exception itself: its message, cause or properties may hold secrets (F-240).
      if (!isConfigurationError(e))
        console.error(`[worker] job ${job.id} crashed (${safeErrorName(e)})`);
      outcome = { status: "failed", capabilityResults: {}, stats: {}, errorSummary: message };
      retry = !isPermanent(e) && job.attempts < job.max_attempts;
      // Never overwrite a disabled (revoked) connection; the fence rejects it in any case.
      if (isPermanent(e))
        await jobDb
          .from("cloud_connections")
          .update({ status: "error", status_message: message })
          .eq("id", job.connection_id)
          .eq("organization_id", job.organization_id)
          .neq("status", "disabled");
    }
  } finally {
    await heartbeat.stop();
  }

  const now = new Date();
  // Capabilities that failed for a temporary reason (throttling, timeouts) get a narrower,
  // delayed follow-up job instead of waiting for the next scheduled run (CB-12). The obligation
  // is written in the same fenced update as the result, so it cannot be lost if this worker stops
  // before the follow-up is queued (CX-C1-04). An earlier obligation for a capability this job
  // failed temporarily again waits while this one is open and acts itself if this one ends
  // outside its own chain (CX-C1-R2-01, CX-C1-R3-01).
  // A controlled acceptance attempt is terminal even on a pre-collection failure.
  if (controlled) retry = false;
  const followUp = !retry && outcome.followUp?.capabilities.length ? outcome.followUp : null;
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
        // finished_at and finish_seq are set by the database as the job becomes final, so
        // lifecycle comparisons use one clock (sync_jobs_finalized trigger).
        status: outcome.status,
        progress: 100,
        stage: "finished",
        locked_by: null,
        locked_at: null,
        capability_results: outcome.capabilityResults as Json as NonNullable<Json>,
        stats: outcome.stats as NonNullable<Json>,
        error_summary: outcome.errorSummary?.slice(0, 2000) ?? null,
        ...(followUp
          ? {
              follow_up_capabilities: followUp.capabilities,
              follow_up_wait_seconds:
                followUp.retryAfterMs !== null ? Math.ceil(followUp.retryAfterMs / 1000) : null,
              follow_up_state: "pending",
            }
          : {}),
      };
  const { data: finished, error: finishError } = await jobDb
    .from("sync_jobs")
    .update(update)
    .eq("id", job.id)
    .eq("claim_generation", job.claim_generation)
    .eq("status", "running")
    .select("id");
  if (
    fenceErrorFromDb(finishError) instanceof LeaseLostError ||
    (!finishError && !finished?.length)
  ) {
    log(`job ${job.id}: lease lost before the result was recorded; result discarded`);
    return { jobId: job.id, outcome, recorded: false };
  }
  if (finishError)
    throw new WorkerDbError(
      `Recording the job result failed (database error ${safeDbCode(finishError)})`,
    );
  // Queue the follow-up now. The database bounds the chain and the delay and records the
  // outcome on the job; the job is no longer running, so the call carries no lease. If this
  // fails, worker maintenance queues the pending intent later.
  // Persist the obligation above, but do not coalesce it into an existing
  // queued retry or advance its run_after in controlled mode.
  if (followUp && !controlled) {
    const { data: queued, error: followUpError } = await db.rpc("schedule_sync_follow_up", {
      p_job_id: job.id,
    });
    if (followUpError)
      log(
        `job ${job.id}: queuing the follow-up failed (database error ${safeDbCode(followUpError)}); maintenance retries it`,
      );
    else if (queued) log(`job ${job.id}: ${queued} follow-up job(s) queued`);
  }
  return { jobId: job.id, outcome, recorded: true };
}

/** A queue failure whose message carries only a database error code, so it may be logged. */
export class WorkerDbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerDbError";
  }
}

/** Periodic maintenance; each step is independent and failures are only logged. */
/** Upload grace period: a picture younger than this may still be about to be referenced. */
const AVATAR_ORPHAN_GRACE_SECONDS = 15 * 60;

/** Removes picture objects no profile points at (OD-10); retried on every maintenance run. */
async function sweepAvatars(db: Db, log: (m: string) => void) {
  const bucket = db.storage.from(AVATAR_BUCKET);
  const result = await sweepOrphanAvatars({
    orphans: async () => {
      const { data, error } = await db.rpc("avatar_orphans", {
        p_grace_seconds: AVATAR_ORPHAN_GRACE_SECONDS,
      });
      return { data: data?.map((r) => r.name) ?? null, error };
    },
    remove: async (paths) => ({ error: (await bucket.remove(paths)).error }),
  });
  if (result.removed) log(`removed ${result.removed} orphaned profile picture(s)`);
  if (result.failed) log("profile picture sweep incomplete; retrying on the next run");
}

export async function runMaintenance(db: Db, log: (m: string) => void = () => {}) {
  const recovered = await db.rpc("recover_stale_sync_jobs", { p_stale_seconds: 600 });
  if (recovered.error) log(`recover_stale_sync_jobs failed (${safeDbCode(recovered.error)})`);
  else if (recovered.data) log(`recovered ${recovered.data} stale job(s)`);
  const enqueued = await db.rpc("enqueue_scheduled_syncs");
  if (enqueued.error) log(`enqueue_scheduled_syncs failed (${safeDbCode(enqueued.error)})`);
  else if (enqueued.data) log(`enqueued ${enqueued.data} scheduled sync(s)`);
  // Follow-ups a worker recorded but could not queue (it stopped, or the call failed) (CX-C1-04).
  const followUps = await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 100 });
  if (followUps.error)
    log(`schedule_pending_sync_follow_ups failed (${safeDbCode(followUps.error)})`);
  else if (followUps.data) log(`queued ${followUps.data} pending follow-up job(s)`);
  // End dates pass between two synchronizations too; each threshold is announced once (GR-06).
  const notices = await db.rpc("notify_expiring_credentials");
  if (notices.error) log(`notify_expiring_credentials failed (${safeDbCode(notices.error)})`);
  else if (notices.data) log(`created ${notices.data} credential notice(s)`);
  const retention = await db.rpc("apply_retention");
  if (retention.error) log(`apply_retention failed (${safeDbCode(retention.error)})`);
  else {
    // Organizations are processed independently; one that could not be processed (for
    // example unreadable settings) is reported without blocking the others (F-22).
    const failed = (retention.data as { failed_organizations?: unknown } | null)
      ?.failed_organizations;
    if (Array.isArray(failed) && failed.length > 0)
      log(`apply_retention skipped ${failed.length} organization(s): ${failed.join(", ")}`);
  }
  await sweepAvatars(db, log).catch((e) =>
    log(`profile picture sweep failed (${safeErrorName(e)})`),
  );
}
