import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncStateOverview } from "@/lib/domain/types";

const workspace = { org: "org-1" };
vi.mock("@/lib/data/workspace-context", () => ({
  useWorkspace: () => ({ mode: "live", organization: { id: workspace.org } }),
  useRepository: () => ({}),
}));

const { useRefreshOnSyncFinished } = await import("@/lib/data/hooks");

/**
 * CB-13: the connection and the data a job wrote refresh when a job in scope becomes final.
 * CX-C1-10, CX-C1-R2-03: driven by the organization's finish sequence (cursor), so a finish is
 * noticed however many jobs finished between two looks, whatever their finish times; an active
 * job that is no longer active refreshes too; a workspace change starts over.
 */
describe("useRefreshOnSyncFinished", () => {
  const states = (cursor: number, active: string[] = []): SyncStateOverview => ({
    cursor,
    connections: [
      {
        connectionId: "conn",
        active: active.map((id) => ({
          id,
          kind: "full",
          trigger: "manual",
          status: "running",
          runAfter: "2026-12-11T10:00:00Z",
          stage: null,
          progress: 10,
          retryCapabilities: null,
        })),
        lastFinished: null,
        lastPosture: null,
        capabilities: {},
      },
    ],
  });

  function setup() {
    workspace.org = "org-1";
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const hook = renderHook(
      ({ s }: { s: SyncStateOverview | undefined }) => useRefreshOnSyncFinished(s),
      { wrapper, initialProps: { s: undefined as SyncStateOverview | undefined } },
    );
    return { invalidate, hook };
  }

  it("refreshes the workspace once a running job reaches a final state", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ s: states(5, ["a"]) });
    hook.rerender({ s: states(5, ["a"]) });
    expect(invalidate).not.toHaveBeenCalled();
    hook.rerender({ s: states(6) });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["live", "org-1"] });
    hook.rerender({ s: states(6) });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("does not refresh for what was already final when first seen", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ s: states(9) });
    hook.rerender({ s: states(9) });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("refreshes for jobs that started and finished between two looks, however many", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ s: states(100) });
    hook.rerender({ s: states(1100) });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("refreshes when an active job is no longer active", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ s: states(3, ["a", "b"]) });
    hook.rerender({ s: states(3, ["b"]) });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("starts over without a refresh when the workspace changes", () => {
    const { invalidate, hook } = setup();
    hook.rerender({ s: states(1, ["a"]) });
    workspace.org = "org-2";
    hook.rerender({ s: states(50) });
    expect(invalidate).not.toHaveBeenCalled();
  });
});
