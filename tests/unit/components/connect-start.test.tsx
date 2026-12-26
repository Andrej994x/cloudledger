import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { See } from "@/features/connections/connect-path";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * The start of connecting (owner request 2026-12-26): client, what to see, how CloudLedger signs
 * in, what has to be approved. Each scenario ends in the address of the right steps.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/connections/new",
  useSearchParams: () => new URLSearchParams(),
}));
let scoped: string | null = null;
vi.mock("@/lib/data/scope-context", () => ({ useScope: () => ({ clientId: scoped }) }));
const { ConnectStart } = await import("@/features/connections/connect-start");

const CLIENT = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const T1 = "00000000-0000-4000-8000-0000000000d1";
const T2 = "00000000-0000-4000-8000-0000000000d2";
const base = {
  clientId: CLIENT,
  authMethod: "service_principal",
  externalTenantId: T1,
  applicationId: "00000000-0000-4000-8000-0000000000e1",
  status: "active",
  statusMessage: null,
  isSynthetic: false,
  capabilities: {},
  lastSyncAt: null,
  lastSuccessfulSyncAt: null,
};
const azure = (o = {}) => ({
  ...base,
  id: "az",
  provider: "azure",
  displayName: "Contoso Azure",
  newSubscriptions: "ask",
  ...o,
});
const graph = (o = {}) => ({
  ...base,
  id: "gr",
  provider: "microsoft_graph",
  displayName: "Contoso staff",
  permissionCheck: null,
  ...o,
});
const ciam = {
  id: "r1",
  clientId: CLIENT,
  name: "shoppers.example",
  providerType: "Microsoft.AzureActiveDirectory/ciamDirectories",
  properties: { tenantId: T2 },
  lastSeenAt: "2026-12-20T10:00:00Z",
  deletedAt: null,
  missingSince: null,
};
let data: { azure: object[]; graph: object[]; resources: object[]; subscriptions: object[] };
const listGraphConnections = vi.fn<() => Promise<unknown>>();

function show(
  props: { initialClientId?: string; initialSee?: See } = {},
  { role = "owner", isDemo = false }: { role?: Role; isDemo?: boolean } = {},
) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo, settings: { stale_after_hours: 48 } },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role,
    permissions: ROLE_PERMISSIONS[role],
    memberships: [],
  } as unknown as Workspace;
  const of = (rows: object[], id: string | null) =>
    Promise.resolve(rows.filter((r) => !id || (r as { clientId: string }).clientId === id));
  const repository = {
    listClients: async () => [
      { id: CLIENT, name: "Contoso" },
      { id: OTHER, name: "Fabrikam" },
    ],
    listConnections: (id: string | null) => of(data.azure, id),
    listGraphConnections,
    listSubscriptions: (id: string | null) => of(data.subscriptions, id),
    listResources: async () => ({ total: data.resources.length, rows: data.resources }),
  } as unknown as EstateRepository;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repository}>
        <ConnectStart {...props} />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const pick = async (name: RegExp) => fireEvent.click(await screen.findByRole("radio", { name }));
const headings = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const target = () => {
  const link = screen.queryByRole("link", { name: "Continue" });
  return link?.getAttribute("href")?.replace("/app/connections/new", "") ?? null;
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  scoped = CLIENT;
  data = { azure: [], graph: [], resources: [], subscriptions: [] };
  listGraphConnections.mockReset().mockImplementation(async () => data.graph);
  Element.prototype.scrollIntoView = vi.fn();
});

describe("a client without a connection", () => {
  it("asks for the client before anything else", async () => {
    scoped = null;
    show();
    expect(await screen.findByLabelText("Client")).toBeVisible();
    expect(headings()).toEqual(["1. Which client?"]);
    fireEvent.click(screen.getByLabelText("Client"));
    fireEvent.click(await screen.findByRole("option", { name: "Fabrikam" }));
    expect(await screen.findByText("2. What do you want to see?")).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByText("Choose what you want to see.")).toBeVisible();
    await pick(/^Azure resources/);
    expect(target()).toBe(`?type=azure&client=${OTHER}`);
  });

  it("only Azure: the role, its scope and who assigns it, nothing about App Registrations", async () => {
    show();
    await pick(/^Azure resources/);
    expect(headings()).toEqual([
      "1. Which client?",
      "2. What do you want to see?",
      "3. What has to be approved in Microsoft",
    ]);
    const need = within(screen.getByRole("region", { name: "Azure: a role" }));
    expect(need.getByText("Reader", { selector: "strong" })).toBeVisible();
    expect(need.getByText(/Each subscription you assign it on/)).toBeVisible();
    expect(need.getByText(/User Access Administrator/)).toBeVisible();
    expect(screen.queryByRole("region", { name: /Microsoft Graph permissions/ })).toBeNull();
    expect(text()).toMatch(/An Azure role gives no access to users and groups/);
    expect(target()).toBe(`?type=azure&client=${CLIENT}`);
  });

  it("only a directory: the permissions, the whole tenant and who consents", async () => {
    show();
    await pick(/^A Microsoft Entra directory/);
    const need = within(
      screen.getByRole("region", { name: "Directory: Microsoft Graph permissions" }),
    );
    for (const p of ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"])
      expect(need.getByText(new RegExp(p.replace(/\./g, "\\.")))).toBeVisible();
    expect(need.getByText(/The whole tenant/)).toBeVisible();
    expect(need.getByText(/Privileged Role Administrator/)).toBeVisible();
    expect(text()).not.toContain("User.Read.All");
    expect(screen.queryByRole("region", { name: "Azure: a role" })).toBeNull();
    expect(target()).toBe(`?type=graph&client=${CLIENT}`);
  });

  it("both: one or two App Registrations is a choice of its own, with what it means", async () => {
    show();
    await pick(/^Both/);
    expect(target()).toBeNull();
    expect(screen.getByText("Choose how CloudLedger signs in.")).toBeVisible();
    expect(screen.getByRole("radio", { name: /^One App Registration/ })).not.toBeChecked();
    expect(text()).toMatch(/If the secret is exposed or expires, both are affected/);
    expect(text()).toMatch(/an exposed or expired secret affects only its own service/);
    expect(text()).toMatch(/two separate approvals, also with one App Registration/);
    await pick(/^One App Registration/);
    expect(target()).toBe(`?type=shared&client=${CLIENT}`);
    await pick(/^Two App Registrations/);
    expect(target()).toBe(`?type=azure&client=${CLIENT}&then=directory`);
    expect(screen.getByText(/First Azure, then the directory/)).toBeVisible();
  });
});

describe("a client with a connection", () => {
  it("shows what exists with a status per service, and says it stays as it is", async () => {
    data.azure = [azure()];
    data.graph = [graph({ status: "error", statusMessage: "x", externalTenantId: T2 })];
    data.subscriptions = [
      { id: "s1", clientId: CLIENT, connectionId: "az", isSelected: false, choice: "waiting" },
    ];
    show();
    const has = within(await screen.findByTestId("client-has"));
    const items = has.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(await within(items[0]!).findByText(/Choose subscriptions/)).toBeVisible();
    expect(within(items[0]!).getByRole("link", { name: "Contoso Azure" })).toHaveAttribute(
      "href",
      "/app/connections?connection=az",
    );
    expect(items[1]).toHaveTextContent("Contoso staff");
    expect(has.getByText(/their data and their secrets stay as they are/)).toBeVisible();
  });

  it("both, with Azure connected: only the directory is added, also with the same application", async () => {
    data.azure = [azure()];
    show();
    await pick(/^Both/);
    expect(screen.getByText(/Only a directory is added/)).toBeVisible();
    // The tenant of Azure is named without a request to Microsoft; another one can be entered.
    await pick(/Tenant of the Azure connection/);
    await pick(/^One App Registration: the one of Contoso Azure/);
    expect(target()).toBe("?type=shared&source=az");
    await pick(/^Two App Registrations/);
    expect(target()).toBe(`?type=graph&client=${CLIENT}&tenant=${T1}`);
  });

  it("a found directory: named with source and status, never connected by itself", async () => {
    data.azure = [azure()];
    data.graph = [graph()];
    data.resources = [ciam];
    show({ initialSee: "directory" });
    const found = await screen.findByRole("radio", { name: /^shoppers\.example/ });
    expect(found).not.toBeChecked();
    expect(target()).toBeNull();
    expect(screen.getByText("Choose a directory.")).toBeVisible();
    expect(text()).toMatch(/Status: Not connected to Microsoft Graph/);
    expect(text()).toMatch(/never connected automatically/);
    expect(text()).toMatch(/can be incomplete/);
    // The connected directory is not offered again.
    expect(screen.queryByRole("radio", { name: /Tenant of the Azure connection/ })).toBeNull();
    fireEvent.click(found);
    // Another tenant cannot use the application of Azure's own tenant here.
    expect(screen.queryByRole("radio", { name: /App Registration/ })).toBeNull();
    expect(text()).toMatch(/gets its own App Registration, created in that directory/);
    expect(target()).toBe(`?type=graph&client=${CLIENT}&tenant=${T2}`);
    await pick(/^Another directory/);
    expect(target()).toBe(`?type=graph&client=${CLIENT}`);
  });

  it("Azure is added to a connected directory with its application or its own", async () => {
    data.graph = [graph()];
    show({ initialSee: "azure" });
    await pick(/^One App Registration: the one of Contoso staff/);
    expect(target()).toBe("?type=shared&source=gr");
    await pick(/^Two App Registrations/);
    expect(target()).toBe(`?type=azure&client=${CLIENT}`);
  });

  it("a choice made for one client is not carried to another", async () => {
    data.azure = [azure()];
    data.resources = [ciam];
    show({ initialSee: "directory" });
    await pick(/^shoppers\.example/);
    expect(target()).toContain(T2);
    data.resources = [];
    fireEvent.click(screen.getByLabelText("Client"));
    fireEvent.click(await screen.findByRole("option", { name: "Fabrikam" }));
    await screen.findByText("2. What do you want to see?");
    await vi.waitFor(() => expect(target()).toBe(`?type=graph&client=${OTHER}`));
    expect(text()).not.toContain(T2);
  });
});

describe("limits and failures", () => {
  it("a failed list suggests nothing and can be repeated", async () => {
    listGraphConnections.mockRejectedValueOnce(new Error("offline"));
    show({ initialSee: "both" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this data");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/This client already has/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeVisible();
  });

  it("a client in the address that the reader does not see is not named and not used", async () => {
    show({ initialClientId: "00000000-0000-4000-8000-0000000000ff", initialSee: "azure" });
    expect(await screen.findByLabelText("Client")).toHaveTextContent("Choose a client");
    expect(headings()).toEqual(["1. Which client?"]);
    expect(target()).toBeNull();
  });

  it.each(["viewer", "cloud_engineer", "security_analyst", "finance"] as const)(
    "%s cannot start",
    (role) => {
      show({}, { role });
      expect(screen.getByText("You cannot connect tenants")).toBeVisible();
      expect(screen.queryByRole("radio")).toBeNull();
    },
  );

  it("a demo workspace connects nothing", () => {
    show({}, { isDemo: true });
    expect(screen.getByText("Not available in a demo workspace")).toBeVisible();
  });
});
