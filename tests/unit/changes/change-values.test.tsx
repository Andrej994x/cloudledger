import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderRecord } from "@/lib/domain/types";

/**
 * C7.3: a change row is short; the stored values are complete and unaltered in "View details",
 * except for secrets. All values here are synthetic.
 */
const VM =
  "/subscriptions/00000000-0000-0000-0000-0000000000aa/resourceGroups/rg/providers/Microsoft.Web/sites/shop";
const LONG = JSON.stringify({ error: { code: "Conflict", message: "x".repeat(200) } });
const CORRELATION = "11111111-2222-3333-4444-555555555555";
const record = {
  id: "c1",
  connectionId: "k1",
  subscriptionId: "s1",
  source: "resource_change",
  externalId: "c1",
  resourceKey: VM.toLowerCase(),
  title: "microsoft.web/sites",
  state: "Update",
  providerTime: "2026-12-20T10:00:00Z",
  firstSeenAt: "2026-12-20T11:00:00Z",
  lastSeenAt: "2026-12-20T11:00:00Z",
  notReturnedSince: null,
  data: {
    targetResourceType: "microsoft.web/sites",
    changedBy: "someone",
    clientType: "Azure Portal",
    operation: "microsoft.web/sites/write",
    correlationId: CORRELATION,
    propertyChangesTotal: 4,
    propertyChanges: [
      {
        path: "properties.siteConfig.minTlsVersion",
        propertyChangeType: "Update",
        changeCategory: "User",
        previousValue: "1.0",
        newValue: "1.2",
      },
      {
        path: "properties.provisioningError",
        propertyChangeType: "Insert",
        changeCategory: "System",
        previousValue: null,
        newValue: LONG,
      },
      {
        path: "properties.siteConfig.adminPassword",
        propertyChangeType: "Update",
        changeCategory: "User",
        previousValue: "synthetic-old-value",
        newValue: "synthetic-new-value",
      },
    ],
  },
} as unknown as ProviderRecord;

vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({ data: [] }),
  useSubscriptions: () => ({ data: [{ id: "s1", displayName: "Production" }] }),
  useRepoQuery: (key: unknown[]) => ({
    data: key[0] === "resources-by-key" ? new Map() : [record],
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/changes",
  useSearchParams: () => new URLSearchParams(),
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

const { AzureChangeHistory } = await import("@/features/changes/azure-change-history");
const { ChangeDiff } = await import("@/features/changes/change-diff");

describe("Azure change history", () => {
  const show = () => render(<AzureChangeHistory clientId="c1" />);
  const row = () => screen.getByText("siteConfig.minTlsVersion").closest("tr")!;

  it("the row is short: readable type, short values, no JSON and no correlation id", () => {
    show();
    expect(row()).toHaveTextContent("App Service");
    expect(row()).toHaveTextContent(/siteConfig\.minTlsVersion.*1\.0.*1\.2/);
    expect(row()).toHaveTextContent("provisioningError changed; values in details");
    expect(row()).toHaveTextContent("and 2 more properties");
    expect(row().textContent).not.toContain(CORRELATION);
    expect(row().textContent).not.toContain("Conflict");
  });

  it("the details hold every stored value, the id and what was not stored", () => {
    show();
    fireEvent.click(within(row()).getByRole("button", { name: /View details/ }));
    const d = screen.getByRole("dialog");
    expect(d).toHaveTextContent("properties.siteConfig.minTlsVersion");
    expect(d).toHaveTextContent("x".repeat(200));
    expect(d).toHaveTextContent(CORRELATION);
    expect(d).toHaveTextContent("microsoft.web/sites/write");
    expect(d).toHaveTextContent("Recorded by Azure Resource Graph");
    expect(d).toHaveTextContent("Property changes (4)");
    expect(d).toHaveTextContent(/the rest was not stored/);
  });

  it("a secret of an older stored row is replaced in both places", () => {
    const { container } = show();
    fireEvent.click(within(row()).getByRole("button", { name: /View details/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("[redacted]");
    expect(container.ownerDocument.body.textContent).not.toMatch(/synthetic-(old|new)-value/);
  });
});

describe("changes detected by CloudLedger", () => {
  it("shows short values in the row, all values in the details, and names its source", () => {
    render(
      <ChangeDiff
        title="shop changed"
        diff={[
          { path: "properties.httpsOnly", before: false, after: true },
          { path: "tags.owner", before: undefined, after: "team" },
          { path: "properties.rules", before: [{ port: 80 }], after: [{ port: 443 }] },
          { path: "properties.note", before: "", after: "text" },
        ]}
      />,
    );
    const list = screen.getAllByRole("listitem").map((x) => x.textContent);
    expect(list[0]).toContain("false");
    expect(list[0]).toContain("true");
    expect(list[1]).toContain("not set");
    expect(list[2]).toContain("changed; values in details");
    expect(screen.getByText("and 1 more property")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View details: shop changed" }));
    const d = screen.getByRole("dialog");
    expect(d).toHaveTextContent("Detected by CloudLedger");
    expect(d).toHaveTextContent('"port": 443');
    expect(d).toHaveTextContent("Empty text");
    expect(d).toHaveTextContent("Not set");
  });
});
