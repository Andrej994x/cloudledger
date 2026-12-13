/**
 * CloudLedger synchronization worker.
 *
 *   pnpm worker                       # run continuously
 *   pnpm worker --once                # process the queue until empty, then exit
 *   pnpm worker --once --max-seconds 840
 *                                     # bounded run for a scheduler: stop claiming jobs after
 *                                     # 840 s, finish the current job, deliver emails, exit
 *
 * Besides synchronization jobs it runs maintenance (stale-job recovery, scheduled syncs,
 * retention) and delivers queued notification emails (G-03) through EMAIL_TRANSPORT.
 * With WORKER_HEALTH_PORT set it serves `GET /health` for the host's health check (G-05; see
 * docs/WORKER_OPERATIONS.md).
 *
 *   pnpm worker --scope-connection <id> --preflight
 *                                     # development only: check the configuration and the
 *                                     # scope, report what a scoped run would touch, and exit
 *   pnpm worker --scope-connection <id> [--once] [--max-seconds N]
 *                                     # development only: work on one connection; no scheduled
 *                                     # syncs, retention or global clean-up (WORKER_OPERATIONS.md)
 *
 * Scoped mode refuses to start with NODE_ENV=production, a non-local Supabase API, application
 * or Mailpit URL, a Mailpit that relays or cannot be confirmed not to, an unknown email
 * transport, or a missing, unknown or synthetic connection, or one that shares its client or
 * organization with another connection. Invalid or unknown arguments, and every refusal, exit
 * with code 2.
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
 * SUPABASE_SECRET_KEY and CREDENTIAL_ENCRYPTION_KEYS (see .env.example).
 */
import { hostname } from "node:os";
import type { Server } from "node:http";
import { createAdminClient, createSyncLeaseClient } from "@/lib/supabase/admin";
import { assertMailpitLocalOnly, configuredMailpitUrl, emailTransport } from "@/lib/email";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import { appUrl } from "@/lib/env/public";
import { safeErrorName } from "@/lib/errors/safe";
import {
  resolveWorkerScope,
  runScopedMaintenance,
  scopedPreflight,
  type WorkerScope,
  WorkerScopeError,
} from "@/lib/sync/scoped-worker";
import { processNextJob, runMaintenance, WorkerDbError } from "@/lib/sync/worker";
import {
  parseWorkerArgs,
  runWorkerLoop,
  scopedWorkerEnvironment,
  type ScopedWorkerEnvironment,
  startHealthServer,
  WorkerHealth,
  type WorkerArgs,
  workerRuntimeConfig,
} from "@/lib/sync/worker-runtime";

const log = (m: string) => console.log(`[worker ${new Date().toISOString()}] ${m}`);

/** Refuses to start: the message only, exit code 2, before any database call. */
function refuse(e: unknown): never {
  console.error(`[worker] refused to start: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

let args: WorkerArgs;
let scopedEnv: ScopedWorkerEnvironment | null = null;
try {
  args = parseWorkerArgs(process.argv.slice(2));
  if (args.scopeConnectionId !== null) scopedEnv = scopedWorkerEnvironment();
} catch (e) {
  refuse(e);
}
const { once, maxSeconds, scopeConnectionId, preflight } = args;
const config = workerRuntimeConfig();
const workerId = `${hostname()}:${process.pid}`;
const health = new WorkerHealth(config);

let stopping = false;
let wakeUp: (() => void) | null = null;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    log("stopping after the current job");
    stopping = true;
    health.markStopping();
    wakeUp?.();
  });

/**
 * Scoped mode with Mailpit: Mailpit must be on this machine and relay nothing, checked before
 * the start (no database call before it) and before every delivery (CX-C1-SW-02).
 */
const scopedMailpit = () =>
  scopedEnv?.email.transport === "mailpit"
    ? assertMailpitLocalOnly(configuredMailpitUrl())
    : Promise.resolve();

async function main() {
  if (scopeConnectionId !== null) await scopedMailpit().catch((e) => refuse(e));
  const db = createAdminClient();
  let scope: WorkerScope | null = null;
  if (scopeConnectionId !== null) {
    try {
      scope = await resolveWorkerScope(db, scopeConnectionId);
    } catch (e) {
      refuse(e instanceof WorkerScopeError ? e : new Error(safeErrorName(e)));
    }
    log(
      `SCOPED MODE (development only): connection "${scope.connectionName}" ` +
        `(status ${scope.connectionStatus}) in "${scope.organizationName}"; ` +
        `Supabase ${scopedEnv!.supabase}; email ${scopedEnv!.email.transport}` +
        `${scopedEnv!.email.mailpit ? ` at ${scopedEnv!.email.mailpit} (relay off)` : ""}; ` +
        "no scheduled syncs, retention or global clean-up",
    );
    if (preflight) {
      const report = await scopedPreflight(db, scope).catch((e) => refuse(e));
      log(`preflight: ${report.scopedJobs.length} queued or running job(s) of this connection`);
      for (const j of report.scopedJobs)
        log(`preflight:   ${j.status} ${j.kind} (${j.trigger}), run after ${j.runAfter}`);
      log(`preflight: ${report.otherActiveJobs} job(s) of other connections are left untouched`);
      log("preflight: nothing was claimed, run or changed");
      return;
    }
  }
  let server: Server | null = null;
  if (config.healthPort !== null) {
    server = await startHealthServer(health, { port: config.healthPort, host: config.healthHost });
    log(`health endpoint on ${config.healthHost}:${config.healthPort}/health`);
  }
  const mode = [once ? "once" : null, maxSeconds ? `budget ${maxSeconds}s` : null]
    .filter(Boolean)
    .join(", ");
  log(`started as ${workerId}${mode ? ` (${mode})` : ""}`);

  const { jobs } = await runWorkerLoop(
    {
      health,
      log,
      isStopping: () => stopping,
      // Sleeps end early on a stop signal so shutdown never waits for the poll interval.
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ms);
          wakeUp = () => {
            clearTimeout(t);
            resolve();
          };
        }),
      deliverEmails: async () => {
        if (scope) {
          // Emails stay queued (not marked failed) while Mailpit cannot be confirmed local-only.
          const blocked = await scopedMailpit().then(
            () => null,
            (e: unknown) => (e instanceof Error ? e.message : "check failed"),
          );
          if (blocked) {
            log(`email delivery skipped: ${blocked}`);
            return;
          }
        }
        const r = await deliverNotificationEmails(db, emailTransport(), {
          appUrl: appUrl(),
          ...(scope ? { scopeConnectionId: scope.connectionId } : {}),
        }).catch((e) => ({ sent: 0, failed: 0, error: safeErrorName(e) }));
        if (r.error) log(`email delivery failed (${r.error})`);
        else if (r.sent || r.failed) log(`emails: ${r.sent} sent, ${r.failed} not sent`);
      },
      maintenance: () =>
        (scope ? runScopedMaintenance(db, scope.connectionId, log) : runMaintenance(db, log)).catch(
          (e) => log(`maintenance failed (${safeErrorName(e)})`),
        ),
      processNext: async () => {
        try {
          const result = await processNextJob({
            db,
            leaseClient: createSyncLeaseClient,
            workerId,
            log,
            ...(scope ? { scopeConnectionId: scope.connectionId } : {}),
          });
          if (!result) return { ran: false, ok: true };
          log(
            result.recorded
              ? `job ${result.jobId}: ${result.outcome.status}`
              : `job ${result.jobId}: lease lost, result discarded`,
          );
          return { ran: true, ok: true };
        } catch (e) {
          // Queue failures carry only a database error code; anything else is named only (F-240).
          log(
            e instanceof WorkerDbError ? e.message : `job processing failed (${safeErrorName(e)})`,
          );
          return { ran: false, ok: false };
        }
      },
    },
    { once, maxSeconds, pollMs: 5_000, maintenanceMs: 5 * 60_000, emailMs: 30_000 },
  );
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  log(`stopped (${jobs} job(s) processed)`);
}

main().catch((e) => {
  console.error(`[worker] stopped unexpectedly (${safeErrorName(e)})`);
  process.exit(1);
});
