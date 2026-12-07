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
 * Requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
 * SUPABASE_SECRET_KEY and CREDENTIAL_ENCRYPTION_KEYS (see .env.example).
 */
import { hostname } from "node:os";
import type { Server } from "node:http";
import { createAdminClient, createSyncLeaseClient } from "@/lib/supabase/admin";
import { emailTransport } from "@/lib/email";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import { appUrl } from "@/lib/env/public";
import { safeErrorName } from "@/lib/errors/safe";
import { processNextJob, runMaintenance, WorkerDbError } from "@/lib/sync/worker";
import {
  parseWorkerArgs,
  runWorkerLoop,
  startHealthServer,
  WorkerHealth,
  workerRuntimeConfig,
} from "@/lib/sync/worker-runtime";

const { once, maxSeconds } = parseWorkerArgs(process.argv.slice(2));
const config = workerRuntimeConfig();
const workerId = `${hostname()}:${process.pid}`;
const log = (m: string) => console.log(`[worker ${new Date().toISOString()}] ${m}`);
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

async function main() {
  const db = createAdminClient();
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
        const r = await deliverNotificationEmails(db, emailTransport(), {
          appUrl: appUrl(),
        }).catch((e) => ({ sent: 0, failed: 0, error: safeErrorName(e) }));
        if (r.error) log(`email delivery failed (${r.error})`);
        else if (r.sent || r.failed) log(`emails: ${r.sent} sent, ${r.failed} not sent`);
      },
      maintenance: () =>
        runMaintenance(db, log).catch((e) => log(`maintenance failed (${safeErrorName(e)})`)),
      processNext: async () => {
        try {
          const result = await processNextJob({
            db,
            leaseClient: createSyncLeaseClient,
            workerId,
            log,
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
