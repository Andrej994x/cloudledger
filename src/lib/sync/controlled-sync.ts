import { createHash } from "node:crypto";
import type postgres from "postgres";
import { resolveWorkerScope, scopedPreflight, type ScopedPreflight } from "./scoped-worker";
import {
  controlledJob,
  processControlledFullSync,
  WorkerDbError,
  type SubscriptionListScope,
  type WorkerOptions,
} from "./worker";
import { scopedWorkerEnvironment } from "./worker-runtime";

/**
 * One controlled Full Sync (PL-02): exactly one authorized, untouched manual Full Sync job of
 * exactly one connection, for the owner-authorized real Azure acceptance
 * (`docs/progress/C2_C6_REAL_AZURE_PLAN.md`). Development only, local database only.
 * For a Microsoft Graph connection the one job is its identity synchronization: the first read
 * queued by connecting, or one asked for by hand.
 *
 * - Refuses before any database call: missing or malformed arguments, production, a non-local
 *   Supabase API, application, email or database URL (`scopedWorkerEnvironment`).
 * - Refuses before claiming: an unknown, synthetic or shared connection (`check_worker_scope`),
 *   a job that is not this connection's queued, untouched manual Full Sync, or one that is not
 *   first in the connection's queue (`processControlledFullSync`).
 * - Claims and runs only that job, with the single-attempt reader; no polling, maintenance,
 *   scheduled sync, retention, email delivery or follow-up scheduling. A follow-up the job asks
 *   for stays recorded on the job (`follow_up_state = 'pending'`) and is not queued.
 * - Fingerprints every other queued or running job before and after, and reports whether the
 *   queue was left exactly as it was.
 *
 * With `--subscriptions-only` the one job is a manual check of an Azure connection's subscription
 * list, for exactly the given organization and client. It cannot become a synchronization: a Full
 * Sync job is refused, and the reader can send one GET of the list and nothing else
 * (`SubscriptionListTransport`). A list with a further page is stopped there and stores nothing.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ControlledArgs {
  connectionId: string;
  jobId: string;
  /** Check and report only; nothing is claimed, run or changed. */
  preflight: boolean;
  /** `--subscriptions-only`: read only the subscription list, for this organization and client. */
  list?: SubscriptionListScope;
}

/**
 * Parses `--connection <uuid> --job <uuid> [--preflight]`, or the same with
 * `--subscriptions-only --organization <uuid> --client <uuid>`; anything else is refused.
 */
export function parseControlledArgs(argv: readonly string[]): ControlledArgs {
  let connectionId: string | null = null;
  let jobId: string | null = null;
  let organizationId: string | null = null;
  let clientId: string | null = null;
  let preflight = false;
  let listOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--preflight" && !preflight) preflight = true;
    else if (a === "--subscriptions-only" && !listOnly) listOnly = true;
    else if (a === "--organization" && organizationId === null) organizationId = argv[++i] ?? "";
    else if (a === "--client" && clientId === null) clientId = argv[++i] ?? "";
    else if (a === "--connection" && connectionId === null) connectionId = argv[++i] ?? "";
    else if (a === "--job" && jobId === null) jobId = argv[++i] ?? "";
    else throw new Error(`Unknown or repeated argument: ${a}`);
  }
  if (!connectionId || !UUID.test(connectionId))
    throw new Error("--connection <connection id> is required");
  if (!jobId || !UUID.test(jobId)) throw new Error("--job <authorized job id> is required");
  const common = {
    connectionId: connectionId.toLowerCase(),
    jobId: jobId.toLowerCase(),
    preflight,
  };
  if (!listOnly) {
    if (organizationId !== null || clientId !== null)
      throw new Error("--organization and --client belong to --subscriptions-only");
    return common;
  }
  if (!organizationId || !UUID.test(organizationId))
    throw new Error("--subscriptions-only requires --organization <organization id>");
  if (!clientId || !UUID.test(clientId))
    throw new Error("--subscriptions-only requires --client <client id>");
  return {
    ...common,
    list: { organizationId: organizationId.toLowerCase(), clientId: clientId.toLowerCase() },
  };
}

/** Refuses a database that is not on this machine, before any query. */
export function assertLocalDatabase(sql: postgres.Sql) {
  if (
    !sql.options.host.length ||
    sql.options.host.some((h) => !["localhost", "127.0.0.1", "::1"].includes(h))
  )
    throw new WorkerDbError("The controlled Full Sync requires a local database");
}

export interface QueueFingerprint {
  /** SHA-256 of every queued or running job except the authorized one (all fields that matter). */
  digest: string;
  jobs: number;
}

/** A fingerprint of the queue apart from the authorized job; ids are only hashed. */
export async function queueFingerprint(
  sql: postgres.Sql,
  exceptJobId: string,
): Promise<QueueFingerprint> {
  const rows = await sql<Record<string, unknown>[]>`
    select id, organization_id, connection_id, kind, trigger, status, priority, run_after,
           attempts, claim_generation, locked_by, follow_up_of, follow_up_state,
           retry_capabilities
      from public.sync_jobs
     where status in ('queued', 'running') and id <> ${exceptJobId}
     order by id`;
  return {
    digest: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    jobs: rows.length,
  };
}

export interface ControlledReport {
  preflight: ScopedPreflight;
  connectionName: string;
  organizationName: string;
  before: QueueFingerprint;
  /** Absent for `--preflight`. */
  run?: {
    recorded: boolean;
    status: string;
    after: QueueFingerprint;
    queueUnchanged: boolean;
    /** Jobs queued as follow-ups of the authorized job (expected: none). */
    followUpJobs: number;
    followUpState: string | null;
    followUpCapabilities: string[] | null;
    /** Requests sent to Azure Resource Manager; null when the job recorded no count. */
    azureRequests: number | null;
    /** What the job recorded as its problem or remark, without provider text. */
    note: string | null;
  };
}

export async function runControlledSync(
  opts: Omit<WorkerOptions, "scopeConnectionId"> & {
    sql: postgres.Sql;
    args: ControlledArgs;
  },
): Promise<ControlledReport> {
  scopedWorkerEnvironment();
  assertLocalDatabase(opts.sql);
  const { sql, args, db } = opts;
  const scope = await resolveWorkerScope(db, args.connectionId);
  const [target] = await sql<
    { connection_id: string; kind: string; trigger: string; status: string; attempts: number }[]
  >`select connection_id, kind, trigger, status, attempts from public.sync_jobs
     where id = ${args.jobId}`;
  if (!target) throw new WorkerDbError("The authorized job does not exist");
  if (target.connection_id !== args.connectionId)
    throw new WorkerDbError("The authorized job belongs to another connection");
  const expected = controlledJob(scope, args.list);
  if (
    target.kind !== expected.kind ||
    !expected.triggers.includes(target.trigger) ||
    target.status !== "queued" ||
    target.attempts !== 0
  )
    throw new WorkerDbError(`The authorized job is not a queued, untouched ${expected.label}`);
  const preflight = await scopedPreflight(db, scope);
  const before = await queueFingerprint(sql, args.jobId);
  const report: ControlledReport = {
    preflight,
    connectionName: scope.connectionName,
    organizationName: scope.organizationName,
    before,
  };
  if (args.preflight) return report;

  const result = await processControlledFullSync({
    ...opts,
    scopeConnectionId: args.connectionId,
    expectedJobId: args.jobId,
    list: args.list,
  });
  const after = await queueFingerprint(sql, args.jobId);
  const [job] = await sql<
    {
      status: string;
      follow_up_state: string | null;
      follow_up_capabilities: string[] | null;
      stats: { api_requests?: unknown } | null;
      error_summary: string | null;
    }[]
  >`select status, follow_up_state, follow_up_capabilities, stats, error_summary
      from public.sync_jobs
     where id = ${args.jobId}`;
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int n from public.sync_jobs where follow_up_of = ${args.jobId}`;
  report.run = {
    recorded: result.recorded,
    status: job?.status ?? "unknown",
    after,
    queueUnchanged: after.digest === before.digest,
    followUpJobs: n,
    followUpState: job?.follow_up_state ?? null,
    followUpCapabilities: job?.follow_up_capabilities ?? null,
    azureRequests: typeof job?.stats?.api_requests === "number" ? job.stats.api_requests : null,
    note: job?.error_summary ?? null,
  };
  return report;
}
