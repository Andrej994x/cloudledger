import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderRecord } from "@/lib/domain/types";
import { resource } from "../factories";

/** D-4: the scope of a role assignment is shown by its real level. */
const SUB = "/subscriptions/00000000-0000-0000-0000-0000000000aa";
const VM = `${SUB}/resourcegroups/rg-app/providers/microsoft.compute/virtualmachines/vm1`;
const GONE = `${SUB}/resourcegroups/rg-app/providers/microsoft.compute/virtualmachines/gone`;
// `scopeLevel` as rows stored before D-4 carry it.
const assignment = (id: string, scope: string | null, scopeLevel: string): ProviderRecord =>
  ({
    id,
    clientId: "c1",
    subscriptionId: "s1",
    source: "role_assignment",
    resourceKey: scope?.toLowerCase() ?? null,
    title: null,
    state: id === "rg" ? "ServicePrincipal" : id === "mg" ? "Group" : "User",
    providerTime: null,
    data: { principalId: `principal-${id}`, scope, scopeLevel, roleDefinitionName: "reader" },
    notReturnedSince: null,
  }) as unknown as ProviderRecord;
const rows = [
  assignment("sub", SUB, "subscription"),
  assignment("rg", `${SUB}/resourceGroups/rg-app`, "resource_group"),
  assignment("vm", VM, "resource"),
  assignment("gone", GONE, "resource"),
  assignment("mg", "/providers/Microsoft.Management/managementGroups/mg1", "management_group"),
  assignment("subres", `${SUB}/providers/Microsoft.Web/things/x`, "unknown"),
  assignment("none", null, "unknown"),
];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/security",
  useSearchParams: () => new URLSearchParams(),
}));
const azure = { displayName: "Azure", status: "active", capabilities: {} };
const identityIn = { clientId: "c1", connectionId: "az1" };
vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({
    data: [
      { ...azure, id: "az1", clientId: "c1", externalTenantId: "T1" },
      { ...azure, id: "az2", clientId: "c1", externalTenantId: "t1" },
      { ...azure, id: "az3", clientId: "c1", externalTenantId: "t2" },
      { ...azure, id: "az9", clientId: "c2", externalTenantId: "t1" },
    ],
  }),
  useGraphConnections: () => ({ data: [], isError: false }),
  useClientName: () => (id: string) => `Client ${id}`,
  useSubscriptions: () => ({ data: [{ id: "s1", displayName: "Prod", connectionId: "az1" }] }),
  useRepoQuery: (key: unknown[]) => ({
    data:
      key[0] === "resources-by-key"
        ? new Map([[`c1|${VM}`, resource({ id: "r1", name: "vm1", externalId: VM })]])
        : key[1] === "managed-identities"
          ? new Map(
              ["rg", "vm", "gone", "mg"].map((id) => [
                `principal-${id}`,
                [{ id: "id1", name: "id-deploy", ...identityIn }],
              ]),
            )
          : key[0] === "directory"
            ? undefined
            : rows,
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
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

const { AccessRbac } = await import("@/features/security/access-rbac");
const { ResourceRef } = await import("@/features/shared/provider-records");

describe("role assignment scopes (D-4)", () => {
  const row = (id: string) => {
    render(<AccessRbac clientId="c1" />);
    return within(screen.getByText(`principal-${id}`).closest("tr")!);
  };
  it("subscription: not inherited, not missing", () => {
    const r = row("sub");
    expect(r.getByText("Subscription", { selector: "p" })).toBeInTheDocument();
    expect(r.queryByText(/Not in inventory|Inherited/)).toBeNull();
  });
  it("resource group: named, never 'Not in inventory'", () => {
    const r = row("rg");
    expect(r.getByText("Resource group")).toBeInTheDocument();
    expect(r.getByText("rg-app")).toBeInTheDocument();
    expect(r.queryByText(/Not in inventory|Inherited/)).toBeNull();
  });
  it("resource: linked when in inventory, labelled when it is not", () => {
    expect(row("vm").getByRole("link", { name: "vm1" })).toHaveAttribute("href", "/inventory/r1");
  });
  it("the same Azure resource of another client is not linked", () => {
    const other = new Map([[`c2|${VM}`, resource({ id: "r2", name: "vm1", externalId: VM })]]);
    render(<ResourceRef clientId="c1" resourceKey={VM} resources={other} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("a resource that really is missing keeps its label", () => {
    expect(row("gone").getByText("Not in inventory")).toBeInTheDocument();
  });
  it("only scopes above the subscription are inherited", () => {
    expect(row("mg").getByText(/· inherited$/)).toBeInTheDocument();
  });
  it("a resource at subscription level is a resource, not inherited", () => {
    const r = row("subres");
    expect(r.getByText("Resource", { selector: "p" })).toBeInTheDocument();
    expect(r.queryByText(/inherited/i)).toBeNull();
  });
  it("no scope is not reported, not a guess", () => {
    const r = row("none");
    expect(r.getAllByText("Not reported").length).toBeGreaterThan(0);
    expect(r.queryByText(/Inherited|Not in inventory/)).toBeNull();
  });
  it("names only a managed identity of the inventory; any other principal keeps its id (C7.3)", () => {
    const named = row("rg");
    expect(named.getByRole("link", { name: "id-deploy" })).toHaveAttribute(
      "href",
      "/inventory/id1",
    );
    expect(named.getByText("principal-rg")).toBeInTheDocument();
    cleanup();
    const other = row("sub");
    expect(other.queryByText("managed identity")).toBeNull();
    // No Microsoft Graph connection: the id stays, and the page says where names come from.
    expect(other.getByText("principal-sub")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^About this data/ }));
    expect(
      screen.getByText(/Names come from the client's optional Microsoft Graph connection/),
    ).toBeInTheDocument();
    expect(screen.getByText(/This is not effective access/)).toBeInTheDocument();
  });
  it("a managed identity of another client, tenant or principal type gives no name", () => {
    const shown = (where: typeof identityIn) => {
      Object.assign(identityIn, where);
      const found = row("rg").queryByRole("link", { name: "id-deploy" }) !== null;
      cleanup();
      return found;
    };
    expect(shown({ clientId: "c1", connectionId: "az2" })).toBe(true);
    expect(shown({ clientId: "c1", connectionId: "az3" })).toBe(false);
    expect(shown({ clientId: "c2", connectionId: "az9" })).toBe(false);
    expect(shown({ clientId: "c1", connectionId: "unknown" })).toBe(false);
    Object.assign(identityIn, { clientId: "c1", connectionId: "az1" });
    // The same id on an assignment for a group.
    expect(row("mg").queryByRole("link", { name: "id-deploy" })).toBeNull();
  });
  it("while the inventory lookup is loading or failed, nothing is called missing", () => {
    render(<ResourceRef clientId="c1" resourceKey={VM} resources={undefined} />);
    expect(screen.getByText("vm1")).toBeInTheDocument();
    expect(screen.queryByText("Not in inventory")).toBeNull();
  });
  it("other views that name a container do not call it missing either", () => {
    render(
      <ResourceRef
        clientId="c1"
        resourceKey={`${SUB}/resourcegroups/rg-old`}
        resources={new Map()}
      />,
    );
    expect(screen.getByText("rg-old")).toBeInTheDocument();
    expect(screen.queryByText("Not in inventory")).toBeNull();
  });
});
