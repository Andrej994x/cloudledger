import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityStatus, Connection, HealthEvent, ProviderRecord } from "@/lib/domain/types";
import { connection } from "../factories";

/** "None listed" is a statement about a complete and current read, and about one client. */
const EVENT = "/subscriptions/s1/providers/microsoft.resourcehealth/events/abcd-123";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const event = (clientId: string): HealthEvent => ({
  id: `event-${clientId}`,
  clientId,
  subscriptionId: `sub-${clientId}`,
  resourceId: null,
  source: "service_health",
  healthState: "degraded",
  title: `Storage issue of ${clientId}`,
  summary: null,
  impactedService: "Storage",
  impactedRegion: "West Europe",
  startedAt: hoursAgo(2),
  resolvedAt: null,
  externalId: EVENT,
});
const impacted = (clientId: string, name: string) =>
  ({
    id: `${clientId}-${name}`,
    clientId,
    subscriptionId: `sub-${clientId}`,
    source: "impacted_resource",
    resourceKey: `/subscriptions/s1/resourcegroups/rg/providers/microsoft.storage/storageaccounts/${name}`,
    title: null,
    state: null,
    providerTime: null,
    data: { eventId: EVENT.toUpperCase() },
    notReturnedSince: null,
  }) as unknown as ProviderRecord;

let connections: Connection[] = [];
let events: HealthEvent[] = [];
let records: ProviderRecord[] = [];
let recordsState: { error: Error | null; isLoading: boolean } = { error: null, isLoading: false };
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/monitoring",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({ data: connections }),
  useSubscriptions: () => ({ data: [] }),
  useClientName: () => (id: string) => `Client ${id}`,
  useRepoQuery: (key: unknown[]) =>
    key[0] === "health-events"
      ? { data: events, error: null, isLoading: false }
      : key[0] === "resources-by-key"
        ? { data: new Map(), error: null, isLoading: false }
        : { data: records, refetch: vi.fn(), ...recordsState },
}));
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => ({ clientId: null, subscriptionId: null, projectId: null, environmentId: null }),
}));
vi.mock("@/lib/data/workspace-context", () => ({
  useCan: () => () => true,
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
const { MaintenanceView } = await import("@/features/monitoring/operations-records");

const read = (status: CapabilityStatus) =>
  connection({ capabilities: { impacted_resources: status } });
const line = (clientId = "c1") =>
  within(screen.getByText(`Storage issue of ${clientId}`).closest("li")!);

beforeEach(() => {
  connections = [read({ status: "available", lastCompleteAt: hoursAgo(1) })];
  events = [event("c1")];
  records = [];
  recordsState = { error: null, isLoading: false };
});

describe("impacted resources of a Service Health event", () => {
  it("none listed, after a complete and current read", () => {
    render(<MaintenanceView clientId={null} />);
    expect(line().getByText(/No impacted resources listed/)).toBeInTheDocument();
  });

  it.each<[string, CapabilityStatus]>([
    ["an old complete read", { status: "available", lastCompleteAt: hoursAgo(100) }],
    ["a newer read that failed", { status: "error", lastCompleteAt: hoursAgo(1) }],
  ])("%s does not say that none are listed now", (_name, status) => {
    connections = [read(status)];
    render(<MaintenanceView clientId={null} />);
    expect(line().queryByText(/No impacted resources listed/)).toBeNull();
    expect(line().getByText(/in the last complete read, which is not current/)).toBeInTheDocument();
  });

  it("never read completely, loading or failed: no statement about none", () => {
    connections = [read({ status: "error" })];
    const { unmount } = render(<MaintenanceView clientId={null} />);
    expect(line().getByText(/not read completely, so some can be missing/)).toBeInTheDocument();
    unmount();
    recordsState = { error: null, isLoading: true };
    render(<MaintenanceView clientId={null} />);
    expect(line().getByText(/Impacted resources: loading/)).toBeInTheDocument();
  });

  it("two clients with the same subscription each see their own resources", () => {
    events = [event("c1"), event("c2")];
    records = [impacted("c1", "stone"), impacted("c2", "sttwo")];
    render(<MaintenanceView clientId={null} />);
    expect(line("c1").getByText(/stone/)).toBeInTheDocument();
    expect(line("c1").queryByText(/sttwo/)).toBeNull();
    expect(line("c2").getByText(/sttwo/)).toBeInTheDocument();
  });
});
