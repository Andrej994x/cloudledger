import { describe, expect, it } from "vitest";
import { connectionJobState } from "@/features/connections/job-state";
import type { SyncJob } from "@/lib/domain/types";

/**
 * CX-C1-R-04: the connection details show a retry only next to the capabilities it was queued
 * for, never a skipped run as a capability's last read, and time, kind and outcome of one job.
 */
const job = (over: Partial<SyncJob>): SyncJob => ({
  id: "j",
  clientId: "c",
  connectionId: "conn",
  kind: "full",
  trigger: "scheduled",
  status: "succeeded",
  attempts: 1,
  progress: 100,
  stage: null,
  capabilityResults: {},
  stats: {},
  errorSummary: null,
  createdAt: "2026-12-11T08:00:00Z",
  runAfter: "2026-12-11T08:00:00Z",
  retryCapabilities: null,
  startedAt: "2026-12-11T08:00:00Z",
  finishedAt: "2026-12-11T08:10:00Z",
  ...over,
});

describe("connectionJobState", () => {
  it("shows a queued retry only next to the capabilities it was queued for", () => {
    const s = connectionJobState([
      job({
        id: "r",
        kind: "security",
        trigger: "retry",
        status: "queued",
        finishedAt: null,
        retryCapabilities: ["defender"],
      }),
    ]);
    expect(s.queuedRetry("defender")?.id).toBe("r");
    // Same job kind, different capability: no retry is claimed for it.
    expect(s.queuedRetry("security")).toBeUndefined();
  });

  it("does not claim a retry for a retry job without recorded capabilities or not queued", () => {
    const s = connectionJobState([
      job({ id: "legacy", kind: "costs", trigger: "retry", status: "queued", finishedAt: null }),
      job({ id: "done", kind: "costs", trigger: "retry", retryCapabilities: ["costs"] }),
      job({
        id: "manual",
        kind: "costs",
        trigger: "manual",
        status: "queued",
        finishedAt: null,
      }),
    ]);
    expect(s.queuedRetry("costs")).toBeUndefined();
  });

  it("never shows a skipped run as the last read, and says it was skipped", () => {
    const s = connectionJobState([
      job({
        id: "new",
        finishedAt: "2026-12-11T09:00:00Z",
        status: "partial",
        capabilityResults: { costs: { status: "skipped", message: "Azure asked to wait" } },
      }),
      job({
        id: "old",
        finishedAt: "2026-12-11T07:00:00Z",
        capabilityResults: { costs: { status: "succeeded", count: 12 } },
      }),
    ]);
    expect(s.lastRead("costs")).toEqual({ status: "succeeded", count: 12 });
    expect(s.skippedLast("costs")?.message).toBe("Azure asked to wait");
    expect(s.last?.id).toBe("new");
  });

  it("reports no skip once a later run read the capability", () => {
    const s = connectionJobState([
      job({
        id: "newer",
        finishedAt: "2026-12-11T10:00:00Z",
        capabilityResults: { costs: { status: "partial" } },
      }),
      job({
        id: "skip",
        finishedAt: "2026-12-11T09:00:00Z",
        capabilityResults: { costs: { status: "skipped" } },
      }),
    ]);
    expect(s.lastRead("costs")?.status).toBe("partial");
    expect(s.skippedLast("costs")).toBeUndefined();
  });

  it("takes the last finished job by finish time, not creation time, and ignores cancelled", () => {
    const s = connectionJobState([
      job({
        id: "created-late",
        createdAt: "2026-12-11T09:00:00Z",
        finishedAt: "2026-12-11T09:05:00Z",
      }),
      job({
        id: "created-early",
        createdAt: "2026-12-10T00:00:00Z",
        finishedAt: "2026-12-11T09:30:00Z",
      }),
      job({ id: "cancelled", status: "cancelled", finishedAt: "2026-12-11T11:00:00Z" }),
    ]);
    expect(s.last?.id).toBe("created-early");
  });
});
