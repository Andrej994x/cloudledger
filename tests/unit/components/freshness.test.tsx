import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScopeFilter } from "@/features/shared/scope-filter";
import type { Connection } from "@/lib/domain/types";
import { connection } from "../factories";

/** C1-13: freshness renders from stored timestamps and the clock only. */
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

let connections: Connection[] = [];
vi.mock("@/lib/data/hooks", () => ({ useConnections: () => ({ data: connections }) }));
vi.mock("@/lib/data/workspace-context", () => ({
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
const { DashboardDataNotice } = await import("@/features/dashboard/data-notice");

const everywhere = {
  scope: { clientId: null, subscriptionId: null, projectId: null, environmentId: null },
  subscriptionConnection: null,
} as unknown as ScopeFilter;
const notice = () => screen.queryByTestId("dashboard-data-notice");
const show = (...list: Partial<Connection>[]) => {
  connections = list.map((c, i) => connection({ id: `c${i}`, displayName: `Tenant ${i}`, ...c }));
  return render(<DashboardDataNotice scope={everywhere} />);
};
beforeEach(() => {
  connections = [];
});

describe("the dashboard names old and missing reads once, for each connection", () => {
  it("names the stale sources and their age", () => {
    show({
      capabilities: {
        costs: { status: "available", lastCompleteAt: hoursAgo(100) },
        inventory: { status: "available", lastCompleteAt: hoursAgo(1) },
      },
    });
    expect(notice()).toHaveTextContent("Tenant 0: stale, last complete read 4 days ago (costs)");
  });

  it.each<[string, Partial<Connection>]>([
    [
      "fresh data",
      { capabilities: { costs: { status: "available", lastCompleteAt: hoursAgo(1) } } },
    ],
    [
      "a disconnected connection",
      {
        status: "disabled",
        capabilities: { costs: { status: "available", lastCompleteAt: hoursAgo(500) } },
      },
    ],
    // Its line under Connections says "Not synced yet"; there is no data that could be old.
    ["a connection that was never read", { capabilities: {} }],
  ])("says nothing for %s", (_name, c) => {
    show(c);
    expect(notice()).toBeNull();
  });

  it("a read that failed without an earlier complete one is not available, not stale (F-02)", () => {
    show({ capabilities: { costs: { status: "error" } } });
    expect(notice()).toHaveTextContent("Tenant 0: not available: costs");
    expect(notice()).not.toHaveTextContent(/stale/);
  });

  it("a source that was read in part is not called unavailable", () => {
    show({ capabilities: { costs: { status: "partial" }, metrics: { status: "error" } } });
    expect(notice()).toHaveTextContent("not available: metrics; read only in part: costs");
  });

  it("each connection has its own line; more than three lead to Connections", () => {
    const old = { capabilities: { costs: { status: "available", lastCompleteAt: hoursAgo(72) } } };
    show(...Array.from({ length: 5 }, () => old as Partial<Connection>));
    expect(screen.getAllByText(/stale, last complete read 3 days ago/)).toHaveLength(3);
    expect(screen.getByRole("link", { name: "2 more connections" })).toBeInTheDocument();
  });
});

// CX-R1-06: an open page advances with time; no new data or synchronization is needed.
describe("freshness advances with time on an open page", () => {
  afterEach(() => vi.useRealTimers());

  it("a connection becomes stale while displayed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00Z"));
    show({
      capabilities: { costs: { status: "available", lastCompleteAt: "2026-12-11T12:01:00Z" } },
    });
    expect(notice()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(notice()).toHaveTextContent("stale, last complete read 2 days ago (costs)");
  });
});
