/**
 * The development worker of one organization, for manual testing with real connections
 * (docs/WORKER_OPERATIONS.md, "One organization"):
 *
 *   pnpm worker:dev start  --organization <id>          # work until stopped
 *   pnpm worker:dev start  --organization <id> --once   # work until no job is due, then exit
 *   pnpm worker:dev status --organization <id>          # is it running, its queue, last results
 *   pnpm worker:dev stop   --organization <id>          # stop it after its current job
 *
 * It runs the queued initial, manual and retry jobs of every connection of that organization,
 * also of clients and connections added while it runs, as the normal worker would. It never takes
 * a job of another organization or of a synthetic connection, schedules no periodic
 * synchronization, and sends no email. Development only: production, a remote Supabase API or a
 * remote database is refused, and so is a missing, malformed, unknown or demo organization.
 *
 * Exit codes: 0 done; 1 a failure; 2 refused to start; 3 `stop` gave up waiting for a long job
 * (the worker still stops after it).
 * Requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY,
 * SUPABASE_DB_URL and CREDENTIAL_ENCRYPTION_KEYS (local values only).
 */
import { hostname } from "node:os";
import postgres from "postgres";
import { createAdminClient, createSyncLeaseClient } from "@/lib/supabase/admin";
import { safeErrorName } from "@/lib/errors/safe";
import { refusalError } from "@/lib/sync/scoped-worker";
import { processNextJob, WorkerDbError } from "@/lib/sync/worker";
import {
  claimOrganizationJob,
  holdWorkerLock,
  listenForStop,
  organizationWorkerDatabaseUrl,
  organizationWorkerStatus,
  parseOrganizationWorkerArgs,
  requestStop,
  resolveOrganizationScope,
  runOrganizationMaintenance,
  type OrganizationWorkerArgs,
} from "@/lib/sync/organization-worker";
import { runWorkerLoop, WorkerHealth, workerRuntimeConfig } from "@/lib/sync/worker-runtime";

const log = (m: string) => console.log(`[dev-worker ${new Date().toISOString()}] ${m}`);
const time = (d: Date) => d.toLocaleString("en-GB");
const STOP_WAIT_MS = 5 * 60_000;

function refuse(e: unknown): never {
  console.error(`[dev-worker] refused: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

let args: OrganizationWorkerArgs;
let url: string;
try {
  args = parseOrganizationWorkerArgs(process.argv.slice(2));
  url = organizationWorkerDatabaseUrl();
} catch (e) {
  refuse(e);
}
const { organizationId } = args;
const connect = (max: number) =>
  postgres(url, {
    max,
    max_lifetime: null,
    connection: { application_name: "cloudledger-dev-worker" },
    onnotice: () => {},
  });

async function start(sql: postgres.Sql) {
  const db = createAdminClient();
  // One connection of its own: the lock lives as long as this process.
  const own = connect(1);
  try {
    if (!(await holdWorkerLock(own, organizationId)))
      refuse(new Error("A development worker of this organization is already running"));
    const workerId = `dev:${hostname()}:${process.pid}`;
    let stopping = false;
    let wakeUp: (() => void) | null = null;
    const stop = () => {
      if (!stopping) log("stopping after the current job");
      stopping = true;
      wakeUp?.();
    };
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop);
    await listenForStop(sql, organizationId, stop);
    log("only this organization's initial, manual and retry jobs; no periodic syncs, no emails");
    log(`started as ${workerId}${args.once ? " (once)" : ""}`);

    const { jobs } = await runWorkerLoop(
      {
        health: new WorkerHealth(workerRuntimeConfig()),
        log,
        isStopping: () => stopping,
        sleep: (ms) =>
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, ms);
            wakeUp = () => {
              clearTimeout(t);
              resolve();
            };
          }),
        deliverEmails: async () => {},
        maintenance: () =>
          runOrganizationMaintenance(sql, organizationId, log).catch((e) =>
            log(
              e instanceof WorkerDbError ? e.message : `maintenance failed (${safeErrorName(e)})`,
            ),
          ),
        processNext: async () => {
          try {
            const result = await processNextJob({
              db,
              leaseClient: createSyncLeaseClient,
              workerId,
              log,
              claim: async () => {
                // Also after the database restarted: no claim without the lock.
                if (!(await holdWorkerLock(own, organizationId)))
                  throw new WorkerDbError("Another development worker holds this organization");
                const job = await claimOrganizationJob(sql, workerId, organizationId);
                if (job)
                  log(`job ${job.id}: ${job.kind} (${job.trigger}), attempt ${job.attempts}`);
                return job;
              },
            });
            if (!result) return { ran: false, ok: true };
            log(
              result.recorded
                ? `job ${result.jobId}: ${result.outcome.status}`
                : `job ${result.jobId}: lease lost, result discarded`,
            );
            return { ran: true, ok: true };
          } catch (e) {
            // Only a database error code or the type of the error, never its text (F-240).
            log(
              e instanceof WorkerDbError
                ? e.message
                : `job processing failed (${safeErrorName(e)})`,
            );
            return { ran: false, ok: false };
          }
        },
      },
      { once: args.once, maxSeconds: null, pollMs: 5_000, maintenanceMs: 5 * 60_000, emailMs: 0 },
    );
    log(`stopped (${jobs} job(s) processed)`);
  } finally {
    await own.end({ timeout: 5 });
  }
}

async function status(sql: postgres.Sql) {
  const s = await organizationWorkerStatus(sql, organizationId);
  console.log(s.runningSince ? `RUNNING since ${time(s.runningSince)}` : "NOT RUNNING");
  console.log(`\nQueue (${s.active.length})`);
  for (const j of s.active)
    console.log(
      `  ${j.client} / ${j.connection}: ${j.kind} (${j.trigger}) ` +
        (j.status === "running"
          ? `running, ${j.progress}%${j.stage ? `, ${j.stage}` : ""}`
          : !j.eligible
            ? "queued, never taken by this worker"
            : j.due
              ? "queued"
              : `queued, not before ${time(j.run_after)}`),
    );
  console.log(`\nLast results (${s.recent.length})`);
  for (const j of s.recent)
    console.log(
      `  ${time(j.finished_at)}  ${j.client} / ${j.connection}: ${j.kind} (${j.trigger}) ` +
        `${j.status}${j.error_summary ? `: ${j.error_summary.slice(0, 200)}` : ""}`,
    );
  console.log(`\nJobs of other organizations, never touched: ${s.otherActiveJobs}`);
}

async function stop(sql: postgres.Sql): Promise<number> {
  const running = async () =>
    (await organizationWorkerStatus(sql, organizationId)).runningSince !== null;
  if (!(await running())) {
    console.log("NOT RUNNING");
    return 0;
  }
  await requestStop(sql, organizationId);
  console.log("Stopping after the current job...");
  for (const end = Date.now() + STOP_WAIT_MS; Date.now() < end;) {
    await new Promise((r) => setTimeout(r, 500));
    if (!(await running())) {
      console.log("STOPPED");
      return 0;
    }
  }
  console.log("A job is still running; the worker stops when it ends. Check with status.");
  return 3;
}

async function main(): Promise<number> {
  const sql = connect(2);
  try {
    const scope = await resolveOrganizationScope(createAdminClient(), sql, organizationId).catch(
      (e) => refuse(refusalError(e)),
    );
    console.log(`Development worker of "${scope.organizationName}"`);
    if (args.command === "stop") return await stop(sql);
    if (args.command === "status") await status(sql);
    else await start(sql);
    return 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(
      `[dev-worker] stopped unexpectedly (${e instanceof WorkerDbError ? e.message : safeErrorName(e)})`,
    );
    process.exit(1);
  },
);
