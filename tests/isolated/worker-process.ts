import { admin, leaseClient } from "../integration/helpers";
import { createAzureReaderFactory, processNextJob, runMaintenance } from "@/lib/sync/worker";
import { createGraphReaderFactory } from "@/lib/sync/graph-reader";
import { loopbackArmFetch, mockEntraTokenProvider } from "./mock-entra";
import { loopbackGraphFetch, mockGraphTokenProvider } from "./mock-graph-server";

/**
 * One Worker process of the isolated fixture: the production claim, lease, engine and
 * credential decryption, with Microsoft replaced by the loopback mock (MOCK_AZURE_URL, and
 * MOCK_GRAPH_URL for Microsoft Graph; without it a Graph job fails, it never leaves loopback).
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
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+$/;
if (!base || !LOOPBACK.test(base)) throw new Error("MOCK_AZURE_URL must be a loopback URL");
const graphBase = process.env.MOCK_GRAPH_URL;
if (graphBase !== undefined && !LOOPBACK.test(graphBase))
  throw new Error("MOCK_GRAPH_URL must be a loopback URL");

const waits: number[] = [];
// Peak memory of this Worker process, sampled every 100 ms (scale evidence).
const peak = { rss: 0, heapUsed: 0 };
const sample = () => {
  const m = process.memoryUsage();
  peak.rss = Math.max(peak.rss, m.rss);
  peak.heapUsed = Math.max(peak.heapUsed, m.heapUsed);
};
const sampler = setInterval(sample, 100);
sampler.unref();
const emit = (line: unknown) => process.stdout.write(`${JSON.stringify(line)}\n`);
const sleep = async (ms: number) => {
  waits.push(ms);
  await new Promise((r) => setTimeout(r, Math.min(ms, 50)));
};
const readerFactory = createAzureReaderFactory({
  tokenProvider: mockEntraTokenProvider(base),
  transport: { fetch: loopbackArmFetch(base), sleep },
});
const graphReaderFactory = graphBase
  ? createGraphReaderFactory({
      tokenProvider: mockGraphTokenProvider(graphBase),
      transport: { fetch: loopbackGraphFetch(graphBase), sleep },
    })
  : async () => {
      throw new Error("this run has no mock Microsoft Graph");
    };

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
      graphReaderFactory,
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
  sample();
  emit({
    workerId,
    done: true,
    jobs,
    waits,
    peakRssMb: Math.round(peak.rss / 1048576),
    peakHeapMb: Math.round(peak.heapUsed / 1048576),
  });
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`worker ${workerId}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
