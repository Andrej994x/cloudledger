import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderRecord } from "@/lib/domain/types";

/** LIM-POLICY-ID (C7.3): a policy id is shown as an id, with the reason, never as a made-up name. */
const GUID = "0a1b2c3d-0000-4000-8000-000000000001";
const ASSIGNMENT =
  "/subscriptions/s/providers/Microsoft.Authorization/policyAssignments/SecurityCenterBuiltIn";
const rec = (o: Partial<ProviderRecord>): ProviderRecord =>
  ({
    connectionId: "k1",
    subscriptionId: "s1",
    resourceKey: null,
    providerTime: null,
    firstSeenAt: "2026-12-20T11:00:00Z",
    lastSeenAt: "2026-12-20T11:00:00Z",
    notReturnedSince: null,
    data: {},
    ...o,
  }) as unknown as ProviderRecord;
const rows = [
  rec({
    id: "a",
    source: "policy_assignment",
    externalId: ASSIGNMENT.toUpperCase(),
    title: "ASC Default",
    data: { enforcementMode: "Default" },
  }),
  rec({
    id: "p1",
    source: "policy_state",
    externalId: "p1",
    title: GUID,
    state: "NonCompliant",
    data: {
      assignmentId: ASSIGNMENT,
      assignmentName: "SecurityCenterBuiltIn",
      definitionId: `/providers/Microsoft.Authorization/policyDefinitions/${GUID}`,
      definitionReferenceId: "enableDefenderForAPIS",
      definitionAction: "AuditIfNotExists",
    },
  }),
  rec({
    id: "p2",
    source: "policy_state",
    externalId: "p2",
    title: "Require a tag",
    state: "NonCompliant",
    data: { assignmentId: "/other", assignmentName: "require-tags" },
  }),
];
vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({ data: [] }),
  useSubscriptions: () => ({ data: [] }),
  useClientName: () => (id: string) => `Client ${id}`,
  useRepoQuery: (key: unknown[]) => ({
    data: key[0] === "resources-by-key" ? new Map() : rows,
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/governance",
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
const { AzurePolicy } = await import("@/features/governance/azure-policy");

describe("policy names", () => {
  it("shows Microsoft's reference and the assignment's display name, and explains the missing name", () => {
    render(<AzurePolicy clientId="c1" />);
    const row = screen.getByText("enableDefenderForAPIS").closest("tr")!;
    expect(within(row).getByText("Non-compliant")).toHaveAttribute(
      "title",
      "Microsoft's value: NonCompliant",
    );
    expect(row).toHaveTextContent("Microsoft reference: enableDefenderForAPIS");
    expect(row).toHaveTextContent("Assignment: ASC Default");
    expect(row).not.toHaveTextContent(GUID);
    expect(screen.getByTestId("policy-name-note")).toHaveTextContent(/not its display name/);
    fireEvent.click(within(row).getByRole("button", { name: /View details/ }));
    const d = screen.getByRole("dialog");
    expect(d).toHaveTextContent(GUID);
    expect(d).toHaveTextContent(ASSIGNMENT);
    expect(d).toHaveTextContent("AuditIfNotExists");
    // In words above, and as Microsoft returned them under "Technical details".
    expect(d).toHaveTextContent("Enforcement of the assignmentEnforced");
    expect(d).toHaveTextContent(/Compliance state \(Microsoft\)\s*NonCompliant/);
    expect(d).toHaveTextContent(/Enforcement mode \(Microsoft\)\s*Default/);
  });
  it("keeps a name Microsoft did return, and an assignment without a stored title by its own name", () => {
    render(<AzurePolicy clientId="c1" />);
    const row = screen.getByText("Require a tag").closest("tr")!;
    expect(row).toHaveTextContent("Assignment: require-tags");
    expect(row).not.toHaveTextContent("Microsoft reference");
  });
  it("the explanation of the section has Microsoft's own values, for whoever has no tooltips", () => {
    render(<AzurePolicy clientId="c1" />);
    fireEvent.click(screen.getByRole("button", { name: /^About this data: / }));
    const d = within(screen.getByRole("dialog"));
    expect(d.getByText("NonCompliant").previousElementSibling).toHaveTextContent("Non-compliant");
    // This word belongs to this section alone.
    expect(d.getByText("Default").previousElementSibling).toHaveTextContent("Enforced");
  });
  it("shows no compliance percentage", () => {
    const { container } = render(<AzurePolicy clientId="c1" />);
    expect(container.textContent).not.toMatch(/\d ?%/);
  });
});
