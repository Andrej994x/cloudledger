import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScopeFilter } from "@/features/shared/scope-filter";
import { IDENTITY_CAPABILITIES, type IdentityCapability } from "@/lib/domain/directory";
import type { CapabilityStatus, GraphConnection } from "@/lib/domain/types";
import { connection } from "../factories";

let graph: GraphConnection[] = [];
vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({ data: [] }),
  useGraphConnections: () => ({ data: graph }),
}));
vi.mock("@/lib/data/workspace-context", () => ({
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
const { DashboardDataNotice } = await import("@/features/dashboard/data-notice");

/** The dashboard said nothing about a directory whose lists were read and whose owners were not. */
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const at = hoursAgo(1);
const ok: CapabilityStatus = { status: "available", checkedAt: at, lastCompleteAt: at };
function show(capabilities: Partial<Record<IdentityCapability, CapabilityStatus>>) {
  graph = [
    {
      ...connection({ id: "g", displayName: "Staff directory" }),
      provider: "microsoft_graph",
      capabilities: {
        ...Object.fromEntries(IDENTITY_CAPABILITIES.map((k) => [k, ok])),
        ...capabilities,
      },
    } as unknown as GraphConnection,
  ];
  render(
    <DashboardDataNotice
      scope={{ scope: { clientId: null }, reads: () => true } as unknown as ScopeFilter}
    />,
  );
}
const notice = () => screen.queryByTestId("dashboard-data-notice");

describe("state of the data on the dashboard: directories", () => {
  beforeEach(() => (graph = []));

  it("names owners and permissions that could not be read, although every list was", () => {
    show({
      directory_application_owners: { status: "error", checkedAt: at, message: "HTTP 503" },
      directory_granted_permissions: { status: "partial", checkedAt: at, message: "2 without" },
    });
    expect(notice()).toHaveTextContent(
      "not available: owners of app registrations; read only in part: granted API permissions",
    );
    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/owners of app registrations.*HTTP 503/);
  });

  it("documented limits and what was never read are no warning", () => {
    show({
      directory_group_members: { status: "partial", checkedAt: at, limitedAt: at },
      directory_federated_credentials: undefined,
    });
    expect(notice()).toBeNull();
  });

  it("an old read with limits is not called a complete one", () => {
    const old = hoursAgo(72);
    show({ directory_group_members: { status: "partial", checkedAt: old, limitedAt: old } });
    expect(notice()).toHaveTextContent("stale, last read 3 days ago (group members)");
    expect(notice()).not.toHaveTextContent("last complete read");
  });
});
