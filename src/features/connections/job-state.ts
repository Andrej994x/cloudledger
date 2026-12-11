import type { Capability, SyncJob } from "@/lib/domain/types";

type CapabilityRun = NonNullable<SyncJob["capabilityResults"][Capability]>;

/**
 * What the connection details show about synchronization, read from the jobs themselves so a
 * time, an outcome and a kind shown together always belong to the same job (C1-11, CX-C1-06).
 * `jobs` must include queued, running and recently finished jobs whatever their age
 * (`listSyncJobs({ includeActive: true })`).
 */
export function connectionJobState(jobs: readonly SyncJob[]) {
  const finished = jobs
    .filter((j) => j.finishedAt && ["succeeded", "partial", "failed"].includes(j.status))
    .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!));
  return {
    /** The most recently finished job. */
    last: finished[0] as SyncJob | undefined,
    /**
     * The capability's result in the most recent finished job that actually read it. A run
     * that skipped it (Azure's wait) is never its last read (CX-C1-R-04).
     */
    lastRead(k: Capability): CapabilityRun | undefined {
      return finished.find(
        (j) => j.capabilityResults[k] && j.capabilityResults[k].status !== "skipped",
      )?.capabilityResults[k];
    },
    /** The capability's result if the most recent finished job that held it skipped it. */
    skippedLast(k: Capability): CapabilityRun | undefined {
      const r = finished.find((j) => j.capabilityResults[k])?.capabilityResults[k];
      return r?.status === "skipped" ? r : undefined;
    },
    /**
     * A queued automatic retry queued for this capability, if any. A retry is never shown next
     * to another capability its job kind also reads (CX-C1-R-04).
     */
    queuedRetry(k: Capability): SyncJob | undefined {
      return jobs.find(
        (j) => j.status === "queued" && j.trigger === "retry" && !!j.retryCapabilities?.includes(k),
      );
    },
  };
}
