import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@/lib/domain/types";
import { connection } from "../factories";

/** F-14: per connection, whether the health sources behind Monitoring delivered data. */
vi.mock("@/lib/data/hooks", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRepoQuery: () => ({ data: undefined, error: null, isLoading: false }),
}));
vi.mock("@/lib/data/workspace-context", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
vi.mock("@/lib/data/use-now", () => ({ useNow: () => new Date("2026-12-15T12:00:00Z") }));

const { HealthReadState } = await import("@/features/monitoring/monitoring-page");

const show = (connections: Connection[]) =>
  render(<HealthReadState clientId={null} connections={connections} />);
const rows = () => screen.getAllByRole("listitem").map((x) => x.textContent ?? "");
/** The row that names the source and the connection. */
const row = (source: string, name: string) =>
  rows().find((x) => x.includes(source) && x.includes(name)) ?? "";

describe("HealthReadState (F-14)", () => {
  it("states per source which connections delivered data", () => {
    show([
      connection({
        id: "a",
        displayName: "Tenant a",
        capabilities: {
          resource_health: { status: "available" },
          service_health: { status: "missing_permission" },
        },
      }),
      connection({
        id: "b",
        displayName: "Tenant b",
        capabilities: {
          resource_health: { status: "available", lastCompleteAt: "2026-12-14T10:00:00Z" },
          service_health: { status: "available", lastCompleteAt: "2026-12-14T10:00:00Z" },
        },
      }),
      connection({ id: "c", displayName: "Tenant c", status: "disabled" }),
    ]);
    expect(row("Service Health", "Tenant a")).toMatch(/^Unavailable/);
    expect(row("Service Health", "Tenant a")).toContain("No complete read yet");
    expect(row("Resource Health", "Tenant a")).toMatch(/^Read completely/);
    // Both sources of a connection in the same state take one row.
    expect(row("Resource Health, Service Health", "Tenant b")).toMatch(/^Read completely/);
    expect(rows().join()).not.toContain("Tenant c");
  });

  it("says that an unread source is not the same as no incidents", () => {
    show([connection({ id: "a", capabilities: {} })]);
    screen.getByRole("button", { name: /About this data/ }).click();
    return screen.findByText(/that is not the same as no\s+incidents/);
  });

  it("never counts the connect-time check as collected (UI-2)", () => {
    const check = { status: "available" as const, checkedAt: "2026-12-11T14:12:53Z" };
    show([
      connection({
        id: "lab2",
        displayName: "Lab 2",
        status: "pending",
        capabilities: {
          resource_health: { ...check, source: "connection_check" },
          service_health: { ...check, source: "connection_check" },
        },
      }),
    ]);
    expect(rows()).toHaveLength(1);
    expect(row("Resource Health, Service Health", "Lab 2")).toMatch(/^Not read yet/);
    expect(rows().join()).not.toContain("Read completely");
  });

  it("names incomplete and failed reads, and an incomplete latest read after a complete one", () => {
    show([
      connection({
        id: "a",
        displayName: "Tenant a",
        capabilities: {
          resource_health: { status: "partial", checkedAt: "2026-12-15T10:00:00Z" },
          service_health: {
            status: "error",
            checkedAt: "2026-12-15T10:00:00Z",
            lastCompleteAt: "2026-12-14T10:00:00Z",
          },
        },
      }),
      connection({
        id: "b",
        displayName: "Tenant b",
        capabilities: {
          resource_health: { status: "error" },
          service_health: { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" },
        },
      }),
    ]);
    // Four reads, of two connections: the ones with something to explain come first.
    expect(rows()).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: /^Show all 4 reads \(3 not read/ }));
    expect(row("Resource Health", "Tenant a")).toMatch(/^Partly read/);
    // The data of the earlier complete read is shown, with when it was read and what failed since.
    expect(row("Service Health", "Tenant a")).toContain("Last complete read 14 Dec 2026");
    expect(row("Service Health", "Tenant a")).toContain("Last attempt 15 Dec 2026");
    expect(row("Service Health", "Tenant a")).not.toMatch(/^Read completely/);
    expect(row("Resource Health", "Tenant b")).toMatch(/^Unavailable/);
    expect(row("Service Health", "Tenant b")).toMatch(/^Read completely/);
  });

  it("shows no state without active connections", () => {
    show([connection({ id: "c", status: "disabled" })]);
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByTestId("source-state")).toBeNull();
  });
});
