import { admin, leaseClient } from "../integration/helpers";
import { createAzureReaderFactory, processNextJob, runMaintenance } from "@/lib/sync/worker";
import { loopbackArmFetch, mockEntraTokenProvider } from "./mock-entra";

/**
 * One Worker process of the isolated fixture: the production claim, lease, engine and
 * credential decryption, with Microsoft replaced by the loopback mock (MOCK_AZURE_URL).
 * Backoff sleeps are shortened (capped at 50 ms) and recorded; Retry-After values are still
 * honoured for scheduling follow-ups. Prints one JSON line per job and a final summary.
 *
 *   tsx --conditions=react-server tests/isolated/worker-process.ts <workerId> [--maintenance]
 *       [--max-jobs N] [--scope <connectionId>]
 */
const args = process.argv.slice(2);
const workerId = args[0] ?? `iso-${process.pid}`;
const maintenance = args.includes("--maintenance");
const maxJobs = args.includes("--max-jobs") ? Number(args[args.indexOf("--max-jobs") + 1]) : NaN;
const scope = args.includes("--scope") ? args[args.indexOf("--scope") + 1] : undefined;
const base = process.env.MOCK_AZURE_URL;
if (!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
  throw new Error("MOCK_AZURE_URL must be a loopback URL");

const waits: number[] = [];
const emit = (line: unknown) => process.stdout.write(`${JSON.stringify(line)}\n`);
const readerFactory = createAzureReaderFactory({
  tokenProvider: mockEntraTokenProvider(base),
  transport: {
    fetch: loopbackArmFetch(base),
    sleep: async (ms) => {
      waits.push(ms);
      await new Promise((r) => setTimeout(r, Math.min(ms, 50)));
    },
  },
});

async function main() {
  const db = admin();
  if (maintenance) await runMaintenance(db);
  let jobs = 0;
  for (;;) {
    if (Number.isFinite(maxJobs) && jobs >= maxJobs) break;
    const r = await processNextJob({
      db,
      leaseClient,
      workerId,
      readerFactory,
      heartbeatMs: 1_000,
      ...(scope ? { scopeConnectionId: scope } : {}),
    });
    if (!r) break;
    jobs++;
    emit({
      workerId,
      jobId: r.jobId,
      status: r.outcome.status,
      results: Object.fromEntries(
        Object.entries(r.outcome.capabilityResults).map(([k, v]) => [k, v?.status]),
      ),
      followUp: r.outcome.followUp?.capabilities ?? null,
      at: Date.now(),
    });
  }
  emit({ workerId, done: true, jobs, waits });
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`worker ${workerId}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
