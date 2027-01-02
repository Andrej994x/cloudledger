import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@/lib/domain/types";

/**
 * CX-C2C6-02: in a project or environment scope the dashboard first looks up the scope's
 * resources. When that lookup fails, the Microsoft record tiles say "Not available"; they never
 * keep loading or show a count of zero.
 */
const scope = { clientId: "c1", subscriptionId: null, projectId: "p1", environmentId: null };
const lookupFailed = new Error("scope lookup failed");
const connection = {
  id: "k1",
  displayName: "Azure",
  status: "active",
  capabilities: {
    monitor_alerts: { status: "available" },
    backup_jobs: { status: "available" },
    policy: { status: "available" },
  },
} as unknown as Connection;

vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({ data: [connection] }),
  useSubscriptions: () => ({ data: [] }),
  useRepoQuery: (key: unknown[]) =>
    key[0] === "scope-resources"
      ? { data: undefined, error: lookupFailed, isLoading: false, refetch: vi.fn() }
      : { data: [], error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => scope,
}));
vi.mock("@/lib/data/workspace-context", () => ({
  useCan: () => (p: string) => p !== "costs.view",
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
vi.mock("@/features/shared/forecast", () => ({
  useForecast: () => ({ isLoading: true }),
  ForecastTileValue: () => null,
  forecastTileHint: () => null,
}));

const { OperationsRow } = await import("@/features/dashboard/operations-row");
const { scopedQueryState } = await import("@/features/shared/provider-records");

describe("dashboard tiles when the scope lookup fails (CX-C2C6-02)", () => {
  it("show Not available, not loading and not zero", () => {
    render(<OperationsRow clientId="c1" />);
    const row = screen.getByTestId("operations-row");
    expect(screen.getAllByText("Not available")).toHaveLength(3);
    expect(row.textContent).not.toMatch(/\b0\b/);
    expect(row.querySelector('[data-slot="skeleton"], .animate-pulse')).toBeNull();
    expect(screen.getAllByText(/this is not a count of zero/)).toHaveLength(3);
  });

  it("scopedQueryState: an error ends loading; otherwise loading lasts until the scope is ready", () => {
    expect(
      scopedQueryState({ isLoading: false, error: null }, { ready: false, error: lookupFailed }),
    ).toEqual({ isLoading: false, error: lookupFailed });
    expect(
      scopedQueryState({ isLoading: false, error: null }, { ready: false, error: null }),
    ).toEqual({ isLoading: true, error: null });
    expect(
      scopedQueryState({ isLoading: true, error: null }, { ready: true, error: null }),
    ).toEqual({ isLoading: true, error: null });
    expect(
      scopedQueryState({ isLoading: false, error: null }, { ready: true, error: null }),
    ).toEqual({ isLoading: false, error: null });
  });
});
