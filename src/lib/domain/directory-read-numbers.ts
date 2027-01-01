import { IDENTITY_CAPABILITIES, type IdentityCapability } from "./directory";
import type { SyncJob } from "./types";

/**
 * How many records a read of a Microsoft Entra list or relation returned. The numbers are identity
 * information (C-16): they are stored apart from the job, are requested only with `identity.view`
 * and are shown only in the details of a connection.
 */
export interface ReadNumber {
  /** The synchronization the number belongs to, and its end. */
  jobId: string;
  at: string;
  returned: number;
  /** The answer had gaps or a documented limit, so the number is a minimum. */
  incomplete: boolean;
}
export type ReadNumbers = Partial<Record<IdentityCapability, ReadNumber>>;

/** A finished synchronization with the numbers stored for it. */
export interface NumberedJob extends Pick<SyncJob, "id" | "capabilityResults"> {
  finishedAt: string;
  returned: ReadonlyMap<string, number>;
}

/** The newest number of each data set; `jobs` start with the newest. None is left out, not zero. */
export function latestNumbers(jobs: readonly NumberedJob[]): ReadNumbers {
  const out: ReadNumbers = {};
  for (const k of IDENTITY_CAPABILITIES) {
    const job = jobs.find((j) => j.returned.has(k));
    if (!job) continue;
    const result = job.capabilityResults[k];
    out[k] = {
      jobId: job.id,
      at: job.finishedAt,
      returned: job.returned.get(k)!,
      // A read that succeeded has a message only for its documented limits.
      incomplete: result?.status === "partial" || !!result?.message,
    };
  }
  return out;
}
