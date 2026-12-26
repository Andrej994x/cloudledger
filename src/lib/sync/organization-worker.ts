import "server-only";
import type postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeDbCode } from "@/lib/errors/safe";
import type { Database, Tables } from "@/types/database";
import { WORKER_CONTRACT, WorkerDbError } from "./worker";
import { WorkerScopeError } from "./scoped-worker";
import { scopedWorkerEnvironment } from "./worker-runtime";

/**
 * Development-only worker for ONE organization (`pnpm worker:dev`), for manual testing with real
 * connections in a database that also holds other organizations. It runs jobs exactly as the
 * normal worker does (`processNextJob`); only which jobs it may take is narrower:
 *
 * - it claims, recovers and retries jobs of the given organization and of no other, whatever is
 *   queued elsewhere; every client and connection of that organization is included, also one
 *   added while it runs;
 * - it never takes a job of a synthetic connection, and never a scheduled one: it queues no
 *   periodic synchronization and runs none of the global housekeeping (retention, credential
 *   notices, profile pictures, emails);
 * - one such worker runs per organization, held by a database lock, so its state can be asked
 *   for and it can be told to stop from another terminal.
 *
 * It needs nothing in the database: the normal worker and its functions stay as they are. The
 * statements below are those of `private.claim_sync_job_v0`, `public.recover_stale_sync_jobs` and
 * `public.schedule_pending_sync_follow_ups` with the organization added, sent over a direct
 * connection to a database on this machine; `tests/integration/organization-worker.test.ts`
 * compares the claim with the original.
 */

type Db = SupabaseClient<Database>;
type Job = Tables<"sync_jobs">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMANDS = ["start", "status", "stop"] as const;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];
const STOP_CHANNEL = "cloudledger_dev_worker_stop";
/** Jobs people asked for, and the retries of those. A `scheduled` job is never taken. */
const TRIGGERS = ["initial", "manual", "retry"];
/** The same as the normal worker's maintenance. */
const STALE_SECONDS = 600;

export interface OrganizationWorkerArgs {
  command: (typeof COMMANDS)[number];
  organizationId: string;
  /** `start --once`: work until no job is due, then exit. */
  once: boolean;
}

/** Parses `start|status|stop --organization <uuid>`; anything else is refused. */
export function parseOrganizationWorkerArgs(argv: readonly string[]): OrganizationWorkerArgs {
  const [command, ...rest] = argv.filter((a) => a !== "--");
  if (!COMMANDS.includes(command as OrganizationWorkerArgs["command"]))
    throw new Error("The first argument must be start, status or stop");
  let organizationId: string | null = null;
  let once = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--once" && command === "start" && !once) once = true;
    else if (a === "--organization" && organizationId === null) organizationId = rest[++i] ?? "";
    else if (a.startsWith("--organization=") && organizationId === null)
      organizationId = a.slice("--organization=".length);
    else throw new Error(`Unknown or repeated argument "${a.slice(0, 40)}"`);
  }
  if (organizationId === null || organizationId.trim() === "")
    throw new Error("--organization <organization id> is required");
  if (!UUID.test(organizationId.trim()))
    throw new Error("--organization must be the organization's id (a UUID)");
  return {
    command: command as OrganizationWorkerArgs["command"],
    organizationId: organizationId.trim().toLowerCase(),
    once,
  };
}

/** Refuses anything but a developer machine with a database on it, before any query. */
export function organizationWorkerDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  scopedWorkerEnvironment(env);
  let host: string;
  try {
    host = new URL(env.SUPABASE_DB_URL ?? "").hostname.replace(/^\[|\]$/g, "");
  } catch {
    throw new Error("SUPABASE_DB_URL must be set to the local database");
  }
  if (!LOCAL_HOSTS.includes(host))
    throw new Error("SUPABASE_DB_URL must point at this machine (127.0.0.1, localhost or [::1])");
  return env.SUPABASE_DB_URL!;
}

export interface OrganizationScope {
  organizationId: string;
  organizationName: string;
}

const failed = (what: string, e: unknown) =>
  new WorkerDbError(`${what} failed (database error ${safeDbCode(e)})`);

/**
 * Looks the organization up and refuses (fail closed) when it does not exist, is a demo
 * organization, is not the same one through the API and the direct connection, or when the
 * database expects another version of the worker. Nothing is written.
 */
export async function resolveOrganizationScope(
  db: Db,
  sql: postgres.Sql,
  organizationId: string,
): Promise<OrganizationScope> {
  if (!UUID.test(organizationId ?? ""))
    throw new WorkerScopeError("The organization's id is missing or malformed");
  const { data, error } = await db
    .from("organizations")
    .select("id, name, is_demo, created_at")
    .eq("id", organizationId)
    .maybeSingle();
  if (error)
    throw new WorkerScopeError(
      `The organization could not be read (database error ${safeDbCode(error)})`,
    );
  if (!data) throw new WorkerScopeError("The organization does not exist");
  if (data.is_demo)
    throw new WorkerScopeError("The organization holds demo data, which is never synchronized");
  const direct = await sql<{ created_at: Date }[]>`
    select created_at from public.organizations where id = ${organizationId}`.catch((e) => {
    throw new WorkerScopeError(
      `The local database could not be read (database error ${safeDbCode(e)})`,
    );
  });
  if (direct[0]?.created_at.getTime() !== new Date(data.created_at).getTime())
    throw new WorkerScopeError(
      "SUPABASE_DB_URL and NEXT_PUBLIC_SUPABASE_URL lead to different databases",
    );
  // The database checks the version first and then refuses the empty scope, so this never claims.
  const code = await sql`
    select 1 from public.claim_sync_job_scoped('version-check', null::uuid, ${WORKER_CONTRACT})`.then(
    () => "none",
    (e) => safeDbCode(e),
  );
  if (code !== "22004")
    throw new WorkerScopeError("This worker does not fit the version of the database");
  return { organizationId: data.id, organizationName: data.name };
}

/**
 * Claims the organization's next due job, or returns null. The order, the lock, the lease and the
 * rule of one running job per connection are the normal worker's.
 */
export async function claimOrganizationJob(
  sql: postgres.Sql,
  workerId: string,
  organizationId: string,
): Promise<Job | null> {
  let rows: { job: Job }[];
  try {
    rows = await sql<{ job: Job }[]>`
      update public.sync_jobs j
         set status = 'running', locked_by = ${workerId}, locked_at = now(), heartbeat_at = now(),
             started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, progress = 0,
             stage = 'starting', claim_generation = j.claim_generation + 1
       where j.organization_id = ${organizationId}
         and j.id = (
           select q.id
             from public.sync_jobs q
             join public.cloud_connections c
               on c.id = q.connection_id and c.organization_id = q.organization_id
            where q.organization_id = ${organizationId}
              and not c.is_synthetic and c.auth_method <> 'synthetic'
              and q.trigger = any (${TRIGGERS}::text[])
              and q.status = 'queued' and q.run_after <= now()
              and not exists (select 1 from public.sync_jobs r
                               where r.connection_id = q.connection_id and r.status = 'running')
            order by q.priority, q.run_after
            for update of q skip locked
            limit 1)
      returning to_jsonb(j) as job`;
  } catch (e) {
    // Another worker started a job of the same connection first.
    const err = e as { code?: string; constraint_name?: string };
    if (err.code === "23505" && err.constraint_name === "sync_jobs_one_running_per_connection_uidx")
      return null;
    throw failed("Claiming a job", e);
  }
  const job = rows[0]?.job;
  if (!job) return null;
  if (job.organization_id !== organizationId)
    throw new WorkerDbError(`job ${job.id}: claimed outside the worker's organization; not run`);
  return job;
}

/**
 * Maintenance for the organization alone: jobs whose worker died, and retries that were recorded
 * but not queued yet. Nothing is scheduled, removed or sent.
 */
export async function runOrganizationMaintenance(
  sql: postgres.Sql,
  organizationId: string,
  log: (m: string) => void = () => {},
): Promise<void> {
  const recovered = await sql`
    update public.sync_jobs
       set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
           run_after = now() + make_interval(secs => least(3600, 60 * power(2, attempts))),
           locked_by = null, locked_at = null,
           finished_at = case when attempts >= max_attempts then now() else null end,
           error_summary = coalesce(error_summary, 'Worker stopped responding; job recovered automatically')
     where organization_id = ${organizationId} and status = 'running'
       and coalesce(heartbeat_at, locked_at) < now() - make_interval(secs => ${STALE_SECONDS})
    returning id`.catch((e) => {
    throw failed("Recovering stopped jobs", e);
  });
  if (recovered.length) log(`recovered ${recovered.length} stopped job(s)`);

  const due = await sql<{ id: string }[]>`
    select id from public.sync_jobs
     where organization_id = ${organizationId}
       and follow_up_state in ('pending', 'scheduled') and status not in ('queued', 'running')
       and coalesce(follow_up_check_after, finished_at, '-infinity') <= now()
     order by coalesce(follow_up_check_after, finished_at) nulls first
     limit 100`.catch((e) => {
    throw failed("Reading pending retries", e);
  });
  let queued = 0;
  for (const { id } of due) {
    try {
      const [row] = await sql<{ n: number }[]>`select public.schedule_sync_follow_up(${id}) as n`;
      queued += row?.n ?? 0;
    } catch (e) {
      log(`the retry of job ${id} could not be evaluated (database error ${safeDbCode(e)})`);
      await sql`update public.sync_jobs set follow_up_check_after = now() + interval '1 hour'
                 where id = ${id} and organization_id = ${organizationId}`.catch(() => undefined);
    }
  }
  if (queued) log(`queued ${queued} pending retry job(s)`);
}

const lockKey = (organizationId: string) => `cloudledger:dev-worker:${organizationId}`;

/**
 * Takes or keeps the organization's worker lock on this connection, which must be a client with a
 * single connection. The database releases it as soon as the process ends, however it ends. False
 * when another development worker holds it.
 */
export async function holdWorkerLock(sql: postgres.Sql, organizationId: string): Promise<boolean> {
  if (sql.options.max !== 1) throw new WorkerDbError("The worker lock needs its own connection");
  const key = lockKey(organizationId);
  const [row] = await sql<{ held: boolean }[]>`
    select case when exists (
             select 1 from pg_locks l
              where l.pid = pg_backend_pid() and l.locktype = 'advisory' and l.granted
                and l.objsubid = 1
                and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended(${key}, 0))
           then true else pg_try_advisory_lock(hashtextextended(${key}, 0)) end as held`.catch(
    (e) => {
      throw failed("Taking the worker lock", e);
    },
  );
  return row?.held === true;
}

/** Calls `onStop` when `stop` is asked for this organization from another terminal. */
export async function listenForStop(
  sql: postgres.Sql,
  organizationId: string,
  onStop: () => void,
): Promise<void> {
  await sql.listen(STOP_CHANNEL, (payload) => {
    if (payload === organizationId) onStop();
  });
}

/** Asks the organization's worker to stop after its current job. */
export async function requestStop(sql: postgres.Sql, organizationId: string): Promise<void> {
  await sql`select pg_notify(${STOP_CHANNEL}, ${organizationId})`;
}

export interface OrganizationWorkerStatus {
  /** Since when a development worker holds the lock; null when none runs. */
  runningSince: Date | null;
  active: {
    client: string;
    connection: string;
    kind: string;
    trigger: string;
    status: string;
    progress: number;
    stage: string | null;
    due: boolean;
    run_after: Date;
    /** False for a job this worker never takes (synthetic connection or scheduled). */
    eligible: boolean;
  }[];
  recent: {
    client: string;
    connection: string;
    kind: string;
    trigger: string;
    status: string;
    finished_at: Date;
    error_summary: string | null;
  }[];
  /** Queued or running jobs of other organizations, which this worker never touches. */
  otherActiveJobs: number;
}

/** Whether the organization's worker runs, its queue and its last results. Read-only. */
export async function organizationWorkerStatus(
  sql: postgres.Sql,
  organizationId: string,
): Promise<OrganizationWorkerStatus> {
  try {
    const [worker] = await sql<{ since: Date }[]>`
      select a.backend_start as since
        from pg_locks l join pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.objsubid = 1
         and l.database = (select oid from pg_database where datname = current_database())
         and ((l.classid::bigint << 32) | l.objid::bigint)
             = hashtextextended(${lockKey(organizationId)}, 0)`;
    const active = await sql<OrganizationWorkerStatus["active"]>`
      select cl.name as client, c.display_name as connection, j.kind, j.trigger, j.status,
             j.progress, j.stage, j.run_after <= now() as due, j.run_after,
             not c.is_synthetic and c.auth_method <> 'synthetic'
               and j.trigger = any (${TRIGGERS}::text[]) as eligible
        from public.sync_jobs j
        join public.cloud_connections c on c.id = j.connection_id
        join public.clients cl on cl.id = j.client_id
       where j.organization_id = ${organizationId} and j.status in ('queued', 'running')
       order by j.status desc, j.priority, j.run_after`;
    const recent = await sql<OrganizationWorkerStatus["recent"]>`
      select cl.name as client, c.display_name as connection, j.kind, j.trigger, j.status,
             j.finished_at, j.error_summary
        from public.sync_jobs j
        join public.cloud_connections c on c.id = j.connection_id
        join public.clients cl on cl.id = j.client_id
       where j.organization_id = ${organizationId} and j.finished_at is not null
       order by j.finished_at desc limit 8`;
    const [other] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.sync_jobs
       where organization_id <> ${organizationId} and status in ('queued', 'running')`;
    return {
      runningSince: worker?.since ?? null,
      active: [...active],
      recent: [...recent],
      otherActiveJobs: other?.n ?? 0,
    };
  } catch (e) {
    throw failed("Reading the status", e);
  }
}
