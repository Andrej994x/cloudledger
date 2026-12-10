import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncJob } from "@/lib/domain/types";

vi.mock("@/lib/data/workspace-context", () => ({
  useWorkspace: () => ({ mode: "live", organization: { id: "org-1" } }),
  useRepository: () => ({}),
}));

const { useRefreshOnSyncFinished } = await import("@/lib/data/hooks");

/** CB-13: the connection and the data a job wrote refresh when a polled job finishes. */
describe("useRefreshOnSyncFinished", () => {
  const job = (status: SyncJob["status"]) => ({ id: "job-1", status }) as SyncJob;

  function setup() {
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
  });

  it("does not refresh for jobs that were already finished when first seen", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ jobs: [job("succeeded")] });
    hook.rerender({ jobs: [job("succeeded")] });
    expect(invalidate).not.toHaveBeenCalled();
  });
});
