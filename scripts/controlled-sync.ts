/**
 * One controlled synchronization of one connection, Azure (Full Sync) or Microsoft Graph
 * (development only; PL-02, docs/progress/C2_C6_REAL_AZURE_PLAN.md and
 * docs/progress/MICROSOFT_GRAPH_CORE_PLAN.md):
 *
 *   pnpm sync:controlled --connection <id> --job <authorized job id> --preflight
 *                         # check the scope and the job, fingerprint the queue, change nothing
 *   pnpm sync:controlled --connection <id> --job <authorized job id>
 *                         # claim and run exactly that job, then verify the queue is unchanged
 *   pnpm sync:controlled --subscriptions-only --organization <id> --client <id>
 *                        --connection <id> --job <authorized job id> [--preflight]
 *                         # the same for one manual check of an Azure connection's subscription
 *                         # list: one GET of the list, no data of a subscription, no Full Sync
 *
 * Runs only the given queued, untouched manual synchronization of the given connection, and the
 * job must be first in its queue. An Azure connection must be the only one of its provider in its
 * client and organization; a Microsoft Graph connection may be one of several directories. No
 * polling, maintenance, scheduled syncs, retention, email delivery or follow-up scheduling: a
 * follow-up the job asks for stays recorded on the job and is not queued. Every other queued or
 * running job is fingerprinted before and after.
 *
 * Exit codes: 0 done (or preflight passed) and the queue unchanged; 2 refused or stopped by an
 * error (the message says which; a refusal claims nothing); 3 the job ran but another queued or
 * running job changed; 1 the result could not be recorded or another failure.
 * Requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY,
 * SUPABASE_DB_URL and CREDENTIAL_ENCRYPTION_KEYS (local values only).
 */
import { hostname } from "node:os";
import postgres from "postgres";
import { createAdminClient, createSyncLeaseClient } from "@/lib/supabase/admin";
import { safeErrorName } from "@/lib/errors/safe";
import { parseControlledArgs, runControlledSync } from "@/lib/sync/controlled-sync";
import { scopedWorkerEnvironment } from "@/lib/sync/worker-runtime";

const log = (m: string) => console.log(`[controlled-sync ${new Date().toISOString()}] ${m}`);
const short = (digest: string) => digest.slice(0, 16);

function refuse(e: unknown): never {
  console.error(`[controlled-sync] refused: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

async function main() {
  let args;
  try {
    args = parseControlledArgs(process.argv.slice(2));
    scopedWorkerEnvironment();
  } catch (e) {
    refuse(e);
  }
  const url = process.env.SUPABASE_DB_URL;
  if (!url) refuse(new Error("SUPABASE_DB_URL is required"));
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host))
    refuse(new Error("SUPABASE_DB_URL must be a local database"));
  const sql = postgres(url, { max: 2, onnotice: () => {} });
  try {
    const report = await runControlledSync({
      db: createAdminClient(),
      sql,
      leaseClient: createSyncLeaseClient,
      workerId: `controlled:${hostname()}:${process.pid}`,
      args,
      log,
    }).catch((e) => refuse(e));
    log(`connection "${report.connectionName}" in "${report.organizationName}"`);
    if (args.list) log("only the list of subscriptions may be read, with one request");
    for (const j of report.preflight.scopedJobs)
      log(
        `queue of this connection: ${j.status} ${j.kind} (${j.trigger}), run after ${j.runAfter}`,
      );
    log(`jobs of other connections left untouched: ${report.preflight.otherActiveJobs}`);
    log(
      `queue fingerprint before: ${short(report.before.digest)} (${report.before.jobs} other job(s))`,
    );
    if (!report.run) {
      log("preflight passed: nothing was claimed, run or changed");
      return 0;
    }
    const r = report.run;
    log(`job finished: ${r.status}${r.recorded ? "" : " (result not recorded: lease lost)"}`);
    if (args.list) {
      log(`requests to Azure Resource Manager: ${r.azureRequests ?? "not recorded"}`);
      if (r.note) log(`note: ${r.note}`);
    }
    log(`queue fingerprint after:  ${short(r.after.digest)} (${r.after.jobs} other job(s))`);
    log(
      `follow-up: ${r.followUpState ?? "none"}${r.followUpCapabilities?.length ? ` (${r.followUpCapabilities.join(", ")})` : ""}; queued follow-up jobs: ${r.followUpJobs} (none are queued in controlled mode)`,
    );
    if (!r.queueUnchanged || r.followUpJobs > 0) {
      log("QUEUE CHANGED: another queued or running job differs from before the run");
      return 3;
    }
    log("queue unchanged");
    return r.recorded ? 0 : 1;
  } finally {
    await sql.end();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[controlled-sync] failed: ${safeErrorName(e)}`);
    process.exit(1);
  },
);
