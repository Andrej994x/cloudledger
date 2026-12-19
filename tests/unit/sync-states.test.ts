import { describe, expect, it } from "vitest";
import { activeJobOf, fullSyncBlocked, syncStateOf } from "@/features/connections/job-state";
import { toSyncStateOverview } from "@/lib/data/mappers";
import { syncStatesOf } from "@/lib/data/sync-states";
import type { SyncJob } from "@/lib/domain/types";

/**
 * CX-C1-R-04, CX-C1-R2-03: the connections page shows per-connection state computed per
 * connection (connection_sync_states in the database; the same rules in memory for the demo):
 * a retry only next to the capabilities it was queued for, never a skipped run as a last read,
 * time, kind and outcome of one job, and every active job however many others exist.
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
const stateOf = (jobs: SyncJob[], id = "conn") => syncStateOf(syncStatesOf([id], jobs), id);

describe("per-connection synchronization state", () => {
  it("allows a full request alongside a queued cost retry and protects running and full jobs", () => {
    const retry = job({ kind: "costs", trigger: "retry", status: "queued" });
    expect(fullSyncBlocked(stateOf([retry]))).toBe(false);
    expect(fullSyncBlocked(stateOf([{ ...retry, status: "running" }]))).toBe(true);
    expect(fullSyncBlocked(stateOf([retry, job({ id: "full", status: "queued" })]))).toBe(true);
  });

  it("shows a queued retry only next to the capabilities it was queued for", () => {
    const s = stateOf([
      job({
        id: "r",
        kind: "security",
        trigger: "retry",
        status: "queued",
        finishedAt: null,
        runAfter: "2026-12-11T12:00:00Z",
        retryCapabilities: ["defender"],
      }),
    ]);
    expect(s.capabilities.defender?.retry).toEqual({
      jobId: "r",
      runAfter: "2026-12-11T12:00:00Z",
    });
    expect(s.capabilities.secure_score?.retry).toBeUndefined();
  });

  it("claims no retry for a retry without recorded capabilities, a finished one or a manual job", () => {
    const s = stateOf([
      job({ id: "legacy", kind: "costs", trigger: "retry", status: "queued", finishedAt: null }),
      job({ id: "done", kind: "costs", trigger: "retry", retryCapabilities: ["costs"] }),
      job({ id: "manual", kind: "costs", trigger: "manual", status: "queued", finishedAt: null }),
    ]);
    expect(s.capabilities.costs?.retry).toBeUndefined();
  });

  it("never shows a skipped run as the last read, and says it was skipped", () => {
    const s = stateOf([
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
    expect(s.capabilities.costs?.lastRead).toEqual({
      jobId: "old",
      finishedAt: "2026-12-11T07:00:00Z",
      result: { status: "succeeded", count: 12 },
    });
    expect(s.capabilities.costs?.skipped?.result.message).toBe("Azure asked to wait");
    expect(s.lastFinished?.id).toBe("new");
  });

  it("reports no skip once a later run read the capability", () => {
    const s = stateOf([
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
    expect(s.capabilities.costs?.lastRead?.result.status).toBe("partial");
    expect(s.capabilities.costs?.skipped).toBeUndefined();
  });

  it("takes the last finished job by finish time, not creation time, and ignores cancelled", () => {
    const s = stateOf([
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
    expect(s.lastFinished?.id).toBe("created-early");
  });

  it("keeps every active job and every connection exact, however many other jobs exist", () => {
    const many = Array.from({ length: 1200 }, (_, i) =>
      job({
        id: `f${i}`,
        connectionId: i % 2 ? "a" : "b",
        createdAt: `2026-12-11T09:${String(i % 60).padStart(2, "0")}:00Z`,
        finishedAt: "2026-12-11T10:00:00Z",
      }),
    );
    const oldRetry = job({
      id: "old-retry",
      connectionId: "a",
      kind: "costs",
      trigger: "retry",
      status: "queued",
      createdAt: "2026-12-01T00:00:00Z",
      finishedAt: null,
      retryCapabilities: ["costs"],
    });
    const running = job({
      id: "run",
      connectionId: "b",
      status: "running",
      stage: "costs",
      progress: 55,
      finishedAt: null,
    });
    const overview = syncStatesOf(["a", "b"], [...many, oldRetry, running]);
    expect(syncStateOf(overview, "a").capabilities.costs?.retry?.jobId).toBe("old-retry");
    expect(activeJobOf(syncStateOf(overview, "a"))?.id).toBe("old-retry");
    expect(activeJobOf(syncStateOf(overview, "b"))).toMatchObject({ id: "run", progress: 55 });
    expect(overview.cursor).toBe(1200);
  });

  it("advances the cursor when any job of the scope becomes final", () => {
    const jobs = [job({ id: "a" }), job({ id: "q", status: "queued", finishedAt: null })];
    const before = syncStatesOf(["conn"], jobs).cursor;
    const after = syncStatesOf(
      ["conn"],
      [job({ id: "a" }), job({ id: "q", status: "cancelled", finishedAt: "2026-12-11T08:00:00Z" })],
    ).cursor;
    expect(after).toBeGreaterThan(before);
  });

  it("prefers the running job over queued ones for the progress shown", () => {
    const s = stateOf([
      job({ id: "q", status: "queued", finishedAt: null, createdAt: "2026-12-11T07:00:00Z" }),
      job({ id: "r", kind: "costs", status: "running", finishedAt: null }),
    ]);
    expect(activeJobOf(s)?.id).toBe("r");
  });
});

describe("toSyncStateOverview", () => {
  it("maps the database answer and drops unknown capabilities and malformed parts", () => {
    const o = toSyncStateOverview({
      cursor: 42,
      connections: [
        {
          connection_id: "conn",
          active: [
            {
              id: "q",
              kind: "costs",
              trigger: "retry",
              status: "queued",
              run_after: "2026-12-11T12:00:00Z",
              retry_capabilities: ["costs", "bogus"],
              stage: null,
              progress: 0,
            },
          ],
          last_finished: {
            id: "f",
            kind: "full",
            status: "partial",
            finished_at: "2026-12-11T10:00:00Z",
          },
          capabilities: {
            costs: {
              last_read: {
                job_id: "f",
                finished_at: "2026-12-11T10:00:00Z",
                result: { status: "failed" },
              },
              retry: { job_id: "q", run_after: "2026-12-11T12:00:00Z" },
            },
            bogus: {
              last_read: { job_id: "x", finished_at: "t", result: { status: "succeeded" } },
            },
            metrics: { last_read: { job_id: 3, result: null } },
          },
        },
      ],
    });
    expect(o.cursor).toBe(42);
    const s = o.connections[0]!;
    expect(s.active[0]!.retryCapabilities).toEqual(["costs"]);
    expect(s.lastFinished).toEqual({
      id: "f",
      kind: "full",
      status: "partial",
      finishedAt: "2026-12-11T10:00:00Z",
      errorSummary: null,
    });
    expect(s.capabilities.costs?.lastRead?.result.status).toBe("failed");
    expect(s.capabilities.costs?.retry?.jobId).toBe("q");
    expect(Object.keys(s.capabilities)).toEqual(["costs", "metrics"]);
    expect(s.capabilities.metrics?.lastRead).toBeUndefined();
    expect(toSyncStateOverview(null)).toEqual({ cursor: 0, connections: [] });
  });
});
