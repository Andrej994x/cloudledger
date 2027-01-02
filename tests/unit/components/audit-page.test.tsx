import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** C-03: the database decides what is returned; the page says when that is not everything. */
let allClients = true;
let mayView = true;
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/audit",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/data/hooks", () => ({
  useClientName: () => () => "Client X",
  usePagedQuery: () => ({
    data: { rows: [], total: 0 },
    rows: [],
    total: 0,
    busy: false,
    pagination: { page: 1, pageSize: 25, total: 0, setPage: () => {}, setPageSize: () => {} },
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@/lib/data/scope-context", () => ({ useScope: () => ({ clientId: null }) }));
vi.mock("@/lib/data/workspace-context", () => ({
  useAllClientsAccess: () => allClients,
  useCan: () => () => mayView,
  useHref: () => (h: string) => h,
  useRepository: () => ({}),
  useWorkspace: () => ({ organization: { timezone: "UTC", settings: {} }, isDemo: false }),
}));
// The heading reads the whole scope; it is not what is tested here.
vi.mock("@/components/shared/page-header", () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
const { AuditPage } = await import("@/features/audit/audit-page");

beforeEach(() => {
  allClients = true;
  mayView = true;
});

describe("audit log page", () => {
  it("a member limited to some clients is told which entries are not shown", () => {
    allClients = false;
    render(<AuditPage />);
    expect(screen.getByTestId("audit-limited").textContent).toMatch(
      /only their entries.*members, settings and the organization.*deleted clients, are not shown/,
    );
  });

  it("a member with access to all clients gets no such note", () => {
    render(<AuditPage />);
    expect(screen.queryByTestId("audit-limited")).toBeNull();
  });

  it("names the roles that have access, and no others", () => {
    mayView = false;
    render(<AuditPage />);
    expect(screen.getByText("Owners and administrators can review audit events.")).toBeTruthy();
  });
});
