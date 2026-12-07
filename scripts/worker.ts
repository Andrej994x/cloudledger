/**
 * CloudLedger synchronization worker.
 *
 *   pnpm worker            # run continuously
 *   pnpm worker --once     # process the queue until empty, then exit
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
 * SUPABASE_SECRET_KEY and CREDENTIAL_ENCRYPTION_KEYS (see .env.example).
 */
import { hostname } from "node:os";
import { createAdminClient, createSyncLeaseClient } from "@/lib/supabase/admin";
import { safeErrorName } from "@/lib/errors/safe";
import { processNextJob, runMaintenance, WorkerDbError } from "@/lib/sync/worker";

const once = process.argv.includes("--once");
const POLL_MS = 5_000;
const MAINTENANCE_MS = 5 * 60_000;
const workerId = `${hostname()}:${process.pid}`;
const log = (m: string) => console.log(`[worker ${new Date().toISOString()}] ${m}`);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    log("stopping after the current job");
    stopping = true;
  });

async function main() {
  const db = createAdminClient();
  log(`started as ${workerId}${once ? " (once)" : ""}`);
  let lastMaintenance = 0;
  while (!stopping) {
    if (Date.now() - lastMaintenance > MAINTENANCE_MS) {
      await runMaintenance(db, log).catch((e) => log(`maintenance failed (${safeErrorName(e)})`));
      lastMaintenance = Date.now();
    }
    const result = await processNextJob({
      db,
      leaseClient: createSyncLeaseClient,
      workerId,
      log,
    }).catch((e) => {
      // Queue failures carry only a database error code; anything else is named only (F-240).
      log(e instanceof WorkerDbError ? e.message : `job processing failed (${safeErrorName(e)})`);
      return null;
    });
    if (result) {
      log(
        result.recorded
          ? `job ${result.jobId}: ${result.outcome.status}`
          : `job ${result.jobId}: lease lost, result discarded`,
      );
      continue;
    }
    if (once) break;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  log("stopped");
}

main().catch((e) => {
  console.error(`[worker] stopped unexpectedly (${safeErrorName(e)})`);
  process.exit(1);
});
