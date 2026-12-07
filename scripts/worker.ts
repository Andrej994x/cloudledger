/**
 * CloudLedger synchronization worker.
 *
 *   pnpm worker            # run continuously
 *   pnpm worker --once     # process the queue until empty, then exit
 *
 * Besides synchronization jobs it delivers queued notification emails (G-03) through the
 * transport chosen by EMAIL_TRANSPORT (file, console or none in local development).
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
 * SUPABASE_SECRET_KEY and CREDENTIAL_ENCRYPTION_KEYS (see .env.example).
 */
import { hostname } from "node:os";
import { createAdminClient, createSyncLeaseClient } from "@/lib/supabase/admin";
import { emailTransport } from "@/lib/email";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import { appUrl } from "@/lib/env/public";
import { safeErrorName } from "@/lib/errors/safe";
import { processNextJob, runMaintenance, WorkerDbError } from "@/lib/sync/worker";

const once = process.argv.includes("--once");
const POLL_MS = 5_000;
const MAINTENANCE_MS = 5 * 60_000;
const EMAIL_MS = 30_000;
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
  let lastEmail = 0;
  const deliverEmails = async () => {
    const r = await deliverNotificationEmails(db, emailTransport(), { appUrl: appUrl() }).catch(
      (e) => ({ sent: 0, failed: 0, error: safeErrorName(e) }),
    );
    if (r.error) log(`email delivery failed (${r.error})`);
    else if (r.sent || r.failed) log(`emails: ${r.sent} sent, ${r.failed} not sent`);
    lastEmail = Date.now();
  };
  while (!stopping) {
    if (Date.now() - lastEmail > EMAIL_MS) await deliverEmails();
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
    if (once) {
      await deliverEmails();
      break;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  log("stopped");
}

main().catch((e) => {
  console.error(`[worker] stopped unexpectedly (${safeErrorName(e)})`);
  process.exit(1);
});
