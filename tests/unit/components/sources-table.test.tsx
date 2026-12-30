import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { azureLines } from "@/features/connections/source-lines";
import type { Capability, CapabilityStatus, ConnectionSyncState } from "@/lib/domain/types";
import { connection } from "../factories";

vi.mock("@/lib/data/workspace-context", () => ({
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
const { SourcesTable } = await import("@/features/connections/sources-table");

/**
 * The data sources of a connection, one row each. Ported from the freshness line it replaced
 * (C1-13, F-02 of CBD-31, CX-R1-07): states are never mixed and no time is invented.
 */
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
type Caps = Partial<Record<Capability, CapabilityStatus>>;

function show(capabilities: Caps, sync: ConnectionSyncState | null | undefined = null) {
  const c = connection({ id: "c", capabilities });
  return render(
    <SourcesTable noun="source" staleAfterHours={48} lines={azureLines(c, sync, new Date(), 48)} />,
  );
}
const row = (k: Capability) => screen.getByTestId(`source-${k}`);
const details = (k: Capability) => {
  fireEvent.click(within(row(k)).getByRole("button", { name: /View details/ }));
  return screen.getByRole("dialog");
};

describe("data sources of a connection", () => {
  it("says stale once, with the age of the last complete read", () => {
    show({ costs: { status: "partial", lastCompleteAt: hoursAgo(72), checkedAt: hoursAgo(1) } });
    // Once at every width: beside the name on a narrow panel, in a column of its own on a wide one.
    const said = within(row("costs")).getAllByText("Stale");
    expect(said.map((x) => !!x.closest(".\\@lg\\:hidden"))).toEqual([true, false]);
    expect(said[1]!.closest("td")).toHaveClass("hidden", "@lg:table-cell");
    expect(row("costs")).toHaveTextContent("3 days ago");
    expect(row("costs")).toHaveTextContent("Only part of the data could be read.");
  });

  it("keeps never read, partly read, failed and refused reads apart", () => {
    show({
      metrics: { status: "partial", checkedAt: "2026-12-15T09:15:09Z" },
      costs: { status: "error" },
      defender: { status: "missing_permission" },
      locks: { status: "available", source: "connection_check" },
    });
    expect(row("rbac")).toHaveTextContent("Not read yet");
    expect(row("metrics")).toHaveTextContent("Partly read");
    expect(row("costs")).toHaveTextContent("The latest read failed.");
    expect(row("defender")).toHaveTextContent("does not have permission");
    // The check made while connecting is not a read.
    expect(row("locks")).toHaveTextContent("Not read yet");
    for (const k of ["metrics", "costs", "defender", "locks", "rbac"] as const)
      expect(row(k)).toHaveTextContent("None yet");
  });

  it("invents no time and no number", () => {
    const nothing = { connectionId: "c", active: [], lastFinished: null, capabilities: {} };
    const { unmount } = show(
      { inventory: { status: "available", lastCompleteAt: hoursAgo(1), checkedAt: hoursAgo(1) } },
      nothing,
    );
    expect(row("inventory")).toHaveTextContent("—");
    unmount();
    show({ metrics: { status: "partial" } }, null);
    expect(row("metrics")).toHaveTextContent("Not loaded");
    const d = details("metrics");
    expect(d).toHaveTextContent("Last attemptNone recorded");
    expect(d).toHaveTextContent("Latest readNot loaded");
  });

  it("shows what the read returned, and why Recommendations shows another number", () => {
    const run = { jobId: "j", finishedAt: hoursAgo(1), result: { status: "succeeded", count: 33 } };
    show({ advisor: { status: "available", lastCompleteAt: hoursAgo(1) } }, {
      connectionId: "c",
      active: [],
      lastFinished: null,
      capabilities: { advisor: { lastRead: run } },
    } as unknown as ConnectionSyncState);
    expect(row("advisor")).toHaveTextContent("33");
    const d = details("advisor");
    expect(d).toHaveTextContent("33 recommendations");
    expect(d).toHaveTextContent(/also what it marks as completed or dismissed/);
  });

  it("filters by status, with the number of each", () => {
    show({
      costs: { status: "error", message: "Azure Monitor could not be read. (HTTP 500)" },
      inventory: { status: "available", lastCompleteAt: hoursAgo(1) },
    });
    const filter = screen.getByRole("radiogroup", { name: "Filter sources by status" });
    expect(within(filter).getByRole("radio", { name: /All \(21\)/ })).toBeChecked();
    fireEvent.click(within(filter).getByRole("radio", { name: /unavailable.*\(1\)/i }));
    expect(screen.getAllByTestId(/^source-(?!state)/)).toHaveLength(1);
    expect(details("costs")).toHaveTextContent("Azure Monitor could not be read. (HTTP 500)");
  });
});
