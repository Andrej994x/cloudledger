import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncJob } from "@/lib/domain/types";

const workspace = { org: "org-1" };
vi.mock("@/lib/data/workspace-context", () => ({
  useWorkspace: () => ({ mode: "live", organization: { id: workspace.org } }),
  useRepository: () => ({}),
}));

const { useRefreshOnSyncFinished } = await import("@/lib/data/hooks");

/**
 * CB-13: the connection and the data a job wrote refresh when a polled job finishes.
 * CX-C1-10: a job dropping out of the list is not a finish, a job that started and finished
 * between two polls is, and a workspace change starts over.
 */
describe("useRefreshOnSyncFinished", () => {
  const job = (status: SyncJob["status"], id = "job-1", finishedAt?: string) =>
    ({
      id,
      status,
      finishedAt:
        finishedAt ?? (status === "queued" || status === "running" ? null : "2026-12-11T10:00:00Z"),
    }) as SyncJob;

  function setup() {
    workspace.org = "org-1";
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const hook = renderHook(
      ({ jobs }: { jobs: SyncJob[] | undefined }) => useRefreshOnSyncFinished(jobs),
      { wrapper, initialProps: { jobs: undefined as SyncJob[] | undefined } },
    );
    return { invalidate, hook };
  }

  it("refreshes the workspace once a running job reaches a final state", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("queued")] });
    hook.rerender({ jobs: [job("running")] });
    expect(invalidate).not.toHaveBeenCalled();
    hook.rerender({ jobs: [job("partial")] });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["live", "org-1"] });
    // A stable list causes no further refresh.
    hook.rerender({ jobs: [job("partial")] });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("does not refresh for jobs that were already finished when first seen", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("succeeded")] });
    hook.rerender({ jobs: [job("succeeded")] });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("does not take a running job that dropped out of the list for a finished one", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("running", "old"), job("succeeded", "x")] });
    hook.rerender({ jobs: [job("succeeded", "x")] });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("refreshes for an unseen job that finished at the same time as the latest seen (CX-C1-R-04)", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("succeeded", "a", "2026-12-11T10:00:00Z")] });
    hook.rerender({
      jobs: [
        job("succeeded", "a", "2026-12-11T10:00:00Z"),
        job("partial", "b", "2026-12-11T10:00:00Z"),
      ],
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("refreshes for a job that started and finished between two polls", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("succeeded", "a", "2026-12-11T10:00:00Z")] });
    // An older finished job coming into view is not a new finish.
    hook.rerender({
      jobs: [
        job("succeeded", "a", "2026-12-11T10:00:00Z"),
        job("failed", "b", "2026-12-11T09:00:00Z"),
      ],
    });
    expect(invalidate).not.toHaveBeenCalled();
    hook.rerender({
      jobs: [
        job("partial", "c", "2026-12-11T10:05:00Z"),
        job("succeeded", "a", "2026-12-11T10:00:00Z"),
      ],
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("starts over without a refresh when the workspace changes", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("running", "a")] });
    workspace.org = "org-2";
    hook.rerender({ jobs: [job("succeeded", "z", "2026-12-11T11:00:00Z")] });
    expect(invalidate).not.toHaveBeenCalled();
  });
});
