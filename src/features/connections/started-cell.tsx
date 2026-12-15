import { formatDate } from "@/lib/domain/format";
import type { SyncJob } from "@/lib/domain/types";

/**
 * When a synchronization started (CBD-29 Step A). A job that has not started shows no start
 * time, never its creation time; a queued one says when it may run.
 */
export function StartedCell({ job }: { job: Pick<SyncJob, "startedAt" | "status" | "runAfter"> }) {
  if (job.startedAt)
    return <span className="whitespace-nowrap">{formatDate(job.startedAt, { time: true })}</span>;
  return (
    <span className="whitespace-nowrap text-muted-foreground" data-testid="job-not-started">
      Not started
      {job.status === "queued" && ` · runs after ${formatDate(job.runAfter, { time: true })}`}
    </span>
  );
}
