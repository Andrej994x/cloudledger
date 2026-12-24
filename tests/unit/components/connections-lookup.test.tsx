import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@/lib/domain/types";
import { connection } from "../factories";

/**
 * D-1: "No cloud connection" is shown only when the connections were read and there are none;
 * never while they load and never when loading them failed.
 */
type Q = { data?: unknown; error: Error | null; isLoading: boolean };
const loading: Q = { data: undefined, error: null, isLoading: true };
const failed: Q = { data: undefined, error: new Error("down"), isLoading: false };
const ready = (data: unknown): Q => ({ data, error: null, isLoading: false });
let connections: Q = loading;
let subscriptions: Q = ready([]);
let forecast: Q = ready([]);

vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => connections,
  useSubscriptions: () => subscriptions,
  useRepoQuery: (key: unknown[]) =>
    key[0] === "forecast" ? forecast : { ...ready([]), refetch: vi.fn() },
}));
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => ({ clientId: "c1", subscriptionId: null, projectId: null, environmentId: null }),
}));
vi.mock("@/lib/data/workspace-context", () => ({
  useCan: () => () => true,
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
vi.mock("@/lib/data/use-now", () => ({ useNow: () => new Date("2026-12-22T12:00:00Z") }));

const { OperationsRow } = await import("@/features/dashboard/operations-row");
const { RecordsEmpty } = await import("@/features/shared/provider-records");
const { CapabilityReadState } = await import("@/features/shared/capability-read-state");
const { ConnectionsPending, connectionsLookup } =
  await import("@/features/shared/connections-lookup");

const available = { status: "available", checkedAt: "2026-12-22T11:03:00Z" } as const;
const read: Connection = connection({
  capabilities: { monitor_alerts: available, backup_jobs: available, policy: available },
});

beforeEach(() => {
  connections = loading;
  subscriptions = ready([]);
  forecast = ready([]);
});

describe("dashboard operations row (D-1)", () => {
  const text = () => {
    render(<OperationsRow clientId="c1" />);
    return screen.getByTestId("operations-row").textContent ?? "";
  };
  it("while connections load: skeletons, no statement about connections", () => {
    const t = text();
    expect(t).not.toMatch(/No cloud connection|Not available|could not/);
    expect(document.querySelectorAll('[data-slot="skeleton"], .animate-pulse').length).toBe(4);
  });
  it("when connections failed: says so, never 'no connection' or a count", () => {
    connections = failed;
    const t = text();
    expect(t).not.toMatch(/No cloud connection/);
    expect(screen.getAllByText("Not available")).toHaveLength(4);
    expect(screen.getAllByText(/Cloud connections could not be loaded/)).toHaveLength(4);
    expect(document.querySelector('[data-slot="skeleton"], .animate-pulse')).toBeNull();
  });
  it("when there is none: says there is no cloud connection", () => {
    connections = ready([]);
    expect(text().match(/No cloud connection/g)).toHaveLength(4);
  });
  it("with a connection that was read: shows the counts", () => {
    connections = ready([read]);
    text();
    expect(screen.getAllByText("0")).toHaveLength(3);
    expect(screen.queryByText(/No cloud connection/)).toBeNull();
  });
  it("a failed forecast query is not reported as a missing Microsoft forecast", () => {
    connections = ready([read]);
    forecast = failed;
    expect(text()).toMatch(/stored forecast could not be loaded/);
  });
});

describe("empty record lists and read state (D-1)", () => {
  const empty = (q: Q) =>
    render(
      <RecordsEmpty
        capability="monitor_alerts"
        connections={connectionsLookup(q as Parameters<typeof connectionsLookup>[0])}
        source="Azure Monitor"
        none="No fired alerts returned"
      />,
    );
  it("loading, failed, absent and read are distinguished", () => {
    let v = empty(loading);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/No cloud connection/)).toBeNull();
    v.unmount();
    v = empty(failed);
    expect(screen.getByText("Azure Monitor: read state unknown")).toBeInTheDocument();
    expect(screen.queryByText(/No cloud connection in this scope/)).toBeNull();
    v.unmount();
    v = empty(ready([]));
    expect(screen.getByText("No cloud connection in this scope")).toBeInTheDocument();
    v.unmount();
    empty(ready([read]));
    expect(screen.getByText("No fired alerts returned")).toBeInTheDocument();
  });
  it("the read state line says when the connections could not be loaded", () => {
    render(
      <CapabilityReadState
        capability="policy"
        provider="Azure Policy"
        clientId="c1"
        connections={connectionsLookup({ error: new Error("down") })}
      />,
    );
    expect(screen.getByTestId("read-state-policy")).toHaveTextContent(/read state unknown/);
  });
});

describe("ConnectionsPending (D-1)", () => {
  const show = () => render(<ConnectionsPending clientId="c1">loading…</ConnectionsPending>);
  it("keeps the loading placeholder only while loading", () => {
    show();
    expect(screen.getByText("loading…")).toBeInTheDocument();
  });
  it("ends loading when the connections or the subscriptions failed", () => {
    connections = failed;
    const v = show();
    expect(screen.queryByText("loading…")).toBeNull();
    expect(screen.getByText(/Cloud connections could not be loaded/)).toBeInTheDocument();
    v.unmount();
    connections = ready([read]);
    subscriptions = failed;
    show();
    expect(screen.getByText(/Subscriptions could not be loaded/)).toBeInTheDocument();
  });
});
