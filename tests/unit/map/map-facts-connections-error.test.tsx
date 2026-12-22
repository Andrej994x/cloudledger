import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * CX-C2C6-03: when the connections cannot be loaded, the map cannot know whether the sources
 * behind its badges were read completely, and says so; it never treats the failure as "no
 * connections" and drops the warning.
 */
const state = { connections: { data: undefined, isLoading: false, error: null } as object };

vi.mock("@/lib/data/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConnections: () => state.connections,
  useRepoQuery: () => ({ data: new Map(), error: null, isLoading: false }),
}));
vi.mock("@/lib/data/workspace-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useCan: () => () => true,
}));

const { useMapFacts } = await import("@/features/map/map-page");

describe("map badges when the connections fail to load (CX-C2C6-03)", () => {
  it("shows a notice that badges may be missing", () => {
    state.connections = { data: undefined, isLoading: false, error: new Error("down") };
    const { result } = renderHook(() => useMapFacts("c1", null));
    expect(result.current.facts).not.toBeNull();
    expect(result.current.notice).toMatch(/connections could not be loaded/);
  });
  it("waits while the connections load, and has no notice once every source was read", () => {
    state.connections = { data: undefined, isLoading: true, error: null };
    expect(renderHook(() => useMapFacts("c1", null)).result.current.notice).toBeNull();
    const available = { status: "available" };
    state.connections = {
      data: [
        {
          status: "active",
          capabilities: {
            locks: available,
            monitor_alerts: available,
            backup_items: available,
            impacted_resources: available,
          },
        },
      ],
      isLoading: false,
      error: null,
    };
    expect(renderHook(() => useMapFacts("c1", null)).result.current.notice).toBeNull();
  });
});
