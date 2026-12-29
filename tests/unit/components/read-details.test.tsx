import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { connection } from "../factories";

/** C7.3: short messages hide nothing: cut text, folded reads and their original stay reachable. */
vi.mock("@/lib/data/hooks", () => ({
  useRepoQuery: () => ({ data: undefined, error: null, isLoading: false }),
}));
vi.mock("@/lib/data/workspace-context", () => ({
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
vi.mock("@/lib/data/use-now", () => ({ useNow: () => new Date("2026-12-22T12:00:00Z") }));

const { StoredText } = await import("@/features/shared/read-details");
const { CapabilityReadState } = await import("@/features/shared/capability-read-state");

const LONG = "A stored message that is much longer than two lines of a narrow column. ".repeat(4);

describe("StoredText", () => {
  it("shows a long text in full, without a control that would only repeat it", () => {
    render(<StoredText text={LONG} original={LONG} title="Note" />);
    expect(screen.getByText(LONG.trim()).className).not.toMatch(/line-clamp|truncate/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the original of a reworded text under View details", () => {
    render(<StoredText text="Access denied." original="HTTP 403 Forbidden" title="Note" />);
    fireEvent.click(screen.getByRole("button", { name: "View details: Note" }));
    expect(screen.getByText("HTTP 403 Forbidden")).toBeTruthy();
  });
});

describe("CapabilityReadState with several connections", () => {
  const read = (id: string, at: string, more = {}) =>
    connection({
      id,
      displayName: `Tenant ${id}`,
      capabilities: {
        inventory: { status: "available", checkedAt: at, lastCompleteAt: at, ...more },
      },
    });
  const show = (connections: ReturnType<typeof connection>[]) =>
    render(
      <CapabilityReadState
        capability="inventory"
        provider="Azure inventory"
        clientId={null}
        connections={{ state: "ready", connections }}
      />,
    );
  const a = read("a", "2026-12-22T09:00:00Z");
  const b = read("b", "2026-12-22T03:00:00Z");

  it("takes one line for complete reads, names the oldest and lists each under View details", () => {
    show([a, b]);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    const block = screen.getByTestId("read-state-inventory");
    expect(block).toHaveTextContent("Azure inventory · 2 connections");
    expect(block).toHaveTextContent("Oldest complete read 9 hours ago");
    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    expect(screen.getByText("Tenant a")).toBeTruthy();
    expect(screen.getByText("Tenant b")).toBeTruthy();
  });

  it("never folds a read that is stale or did not complete", () => {
    const stale = read("s", "2026-12-15T09:00:00Z");
    const denied = connection({
      id: "d",
      displayName: "Tenant d",
      capabilities: {
        inventory: { status: "missing_permission", checkedAt: "2026-12-22T09:00:00Z" },
      },
    });
    show([a, b, stale, denied]);
    const rows = screen.getAllByRole("listitem").map((x) => x.textContent);
    expect(rows).toHaveLength(3);
    expect(rows.some((x) => x?.includes("Tenant s"))).toBe(true);
    expect(rows.some((x) => x?.includes("Tenant d"))).toBe(true);
    expect(rows.at(-1)).toContain("2 connections");
  });

  it("names a single connection with the date of its read", () => {
    show([a]);
    const row = screen.getByRole("listitem");
    expect(row).toHaveTextContent("Azure inventory · Tenant a");
    expect(row).toHaveTextContent("Last complete read 22 Dec 2026, 09:00");
  });
});
