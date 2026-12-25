import { DIRECTORY_CAPABILITIES } from "@/lib/domain/directory";
import {
  CAPABILITIES,
  type CapabilityRun,
  type ConnectionSyncState,
  type SourceCapability,
  type SyncJob,
  type SyncStateOverview,
} from "@/lib/domain/types";

const FINISHED = new Set(["succeeded", "partial", "failed"]);

/**
 * Per-connection synchronization state from a list of jobs, with the rules of the database
 * function connection_sync_states (used by the demo, which keeps its jobs in memory): every
 * queued or running job; the last finished job; per capability the last finished job that read
 * it (a skip is never a read), whether the latest finished job that held it skipped it, and the
 * automatic retry queued for it; and the last finished job. `cursor` counts final jobs in scope.
 */
export function syncStatesOf(
  connectionIds: readonly string[],
  jobs: readonly SyncJob[],
): SyncStateOverview {
  const finishedOrder = (a: SyncJob, b: SyncJob) =>
    (b.finishedAt ?? "").localeCompare(a.finishedAt ?? "") || b.id.localeCompare(a.id);
  let cursor = 0;
  const connections = connectionIds.map((connectionId): ConnectionSyncState => {
    const mine = jobs.filter((j) => j.connectionId === connectionId);
    cursor += mine.filter(
      (j) => j.finishedAt && j.status !== "queued" && j.status !== "running",
    ).length;
    const finished = mine.filter((j) => j.finishedAt && FINISHED.has(j.status)).sort(finishedOrder);
    const run = (j: SyncJob, k: SourceCapability): CapabilityRun => ({
      jobId: j.id,
      finishedAt: j.finishedAt!,
      result: j.capabilityResults[k]!,
    });
    const capabilities: ConnectionSyncState["capabilities"] = {};
    // Identity jobs exist only on Microsoft Graph connections, and no other kind does there.
    const sources: readonly SourceCapability[] = mine.some((j) => j.kind === "identity")
      ? DIRECTORY_CAPABILITIES
      : CAPABILITIES;
    for (const k of sources) {
      const read = finished.find(
        (j) => j.capabilityResults[k] && j.capabilityResults[k].status !== "skipped",
      );
      const latest = finished.find((j) => j.capabilityResults[k]);
      const retry = mine
        .filter((j) => j.status === "queued" && j.trigger === "retry")
        .filter((j) => !!j.retryCapabilities?.includes(k))
        .sort((a, b) => a.runAfter.localeCompare(b.runAfter))[0];
      capabilities[k] = {
        ...(read ? { lastRead: run(read, k) } : {}),
        ...(latest?.capabilityResults[k]?.status === "skipped" ? { skipped: run(latest, k) } : {}),
        ...(retry ? { retry: { jobId: retry.id, runAfter: retry.runAfter } } : {}),
      };
    }
    const last = finished[0];
    return {
      connectionId,
      active: mine
        .filter((j) => j.status === "queued" || j.status === "running")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((j) => ({
          id: j.id,
          kind: j.kind,
          trigger: j.trigger,
          status: j.status as "queued" | "running",
          runAfter: j.runAfter,
          stage: j.stage,
          progress: j.progress,
          retryCapabilities: j.retryCapabilities,
        })),
      lastFinished: last
        ? {
            id: last.id,
            kind: last.kind,
            status: last.status,
            finishedAt: last.finishedAt!,
            errorSummary: last.errorSummary,
          }
        : null,
      capabilities,
    };
  });
  return { cursor, connections };
}
