import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowParams } from "@/features/connections/connect-flow";
import type { EstateRepository, SubscriptionChoiceInput, Workspace } from "@/lib/data/repository";
import { ScopeProvider, useScope } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { failedCheckHealth } from "@/lib/domain/access-health";
import { SIGN_IN_MESSAGE } from "@/lib/domain/sign-in";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * Connections > Add connection (owner request 2026-12-26): one flow with Setup, Authentication
 * and Review & Sync. The client is the one of the header; nothing is sent to Microsoft before
 * "Verify & connect" and nothing is synchronized before the last action.
 */
const push = vi.fn();
const replace = vi.fn();
const router = { push, replace };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/app/connections/new",
  useSearchParams: () => new URLSearchParams(),
}));
type Action = (v: Record<string, unknown>) => Promise<unknown>;
const connectAzure = vi.fn<Action>();
const consent = vi.fn<Action>();
const connectGraph = vi.fn<Action>();
const connectNew = vi.fn<Action>();
const connectStored = vi.fn<Action>();
vi.mock("@/server/connection-actions", () => ({
  connectServicePrincipal: connectAzure,
  startAzureConsent: consent,
}));
vi.mock("@/server/graph-connection-actions", () => ({ connectMicrosoftGraph: connectGraph }));
vi.mock("@/server/shared-application-actions", () => ({
  connectSharedApplication: connectNew,
  connectWithStoredApplication: connectStored,
}));
const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock("sonner", () => ({ toast }));
const { ConnectFlow } = await import("@/features/connections/connect-flow");

const CLIENT = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const HIDDEN = "00000000-0000-4000-8000-0000000000ff";
const T1 = "00000000-0000-4000-8000-0000000000d1";
const T2 = "00000000-0000-4000-8000-0000000000d2";
const APP = "00000000-0000-4000-8000-0000000000e1";
const AZ = "00000000-0000-4000-8000-0000000000c1";
const GR = "00000000-0000-4000-8000-0000000000c2";
const SECRET = "TEST_ONLY_secret";
const base = {
  clientId: CLIENT,
  authMethod: "service_principal",
  externalTenantId: T1,
  applicationId: APP,
  status: "active",
  statusMessage: null,
  isSynthetic: false,
  capabilities: {},
  lastSyncAt: null,
  lastSuccessfulSyncAt: null,
};
const azure = (o = {}) => ({
  ...base,
  id: AZ,
  provider: "azure",
  displayName: "Contoso Azure",
  newSubscriptions: "ask",
  ...o,
});
const graph = (o = {}) => ({
  ...base,
  id: GR,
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
const row = (id: string, displayName: string) => ({
  id,
  clientId: CLIENT,
  connectionId: AZ,
  externalId: id,
  displayName,
  state: "Enabled",
  isSelected: false,
  choice: "waiting",
});
let data: { clients: object[]; azure: object[]; graph: object[]; found: object[]; subs: object[] };
const listClients = vi.fn<() => Promise<unknown>>();
const listGraphConnections = vi.fn<(id: string | null) => Promise<unknown>>();
const listResources = vi.fn<() => Promise<unknown>>();
const saveClient = vi.fn<(v: { name: string }) => Promise<unknown>>();
const chooseSubscriptions = vi.fn<(v: SubscriptionChoiceInput) => Promise<void>>();
const requestSync = vi.fn<(id: string, kind?: string) => Promise<void>>();

const available = { status: "available", source: "connection_check" };
const refused = {
  status: "missing_permission",
  source: "connection_check",
  message: "Needs Group.ReadBasic.All.",
};
const azureSide = {
  connected: true,
  connectionId: AZ,
  next: "choose",
  syncQueued: false,
  subscriptions: 2,
  capabilities: { inventory: available },
};
const graphAnswer = {
  connectionId: GR,
  syncQueued: false,
  sources: { directory_users: available, directory_groups: available },
  permissions: {
    result: "read_only",
    checkedAt: "2026-12-25T10:00:00Z",
    write: [],
    extraRead: [],
    unclear: [],
    missing: [],
  },
};
const graphSide = { connected: true, ...graphAnswer };

/** Stands in for the client selector of the header. */
function Header() {
  const { clientId, setClientId } = useScope();
  return (
    <>
      <output data-testid="scope">{clientId ?? "all"}</output>
      <button onClick={() => setClientId(OTHER)}>Header: Fabrikam</button>
      <button onClick={() => setClientId(null)}>Header: All clients</button>
    </>
  );
}

function show(
  props: Partial<FlowParams> = {},
  {
    role = "owner",
    isDemo = false,
    scope = CLIENT as string | null,
  }: { role?: Role; isDemo?: boolean; scope?: string | null } = {},
) {
  if (scope) localStorage.setItem("s", scope);
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo, settings: { stale_after_hours: 48 } },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role,
    permissions: ROLE_PERMISSIONS[role],
    clientAccess: "all",
    memberships: [],
  } as unknown as Workspace;
  const of = (rows: object[], id: string | null) =>
    rows.filter((r) => !id || (r as { clientId: string }).clientId === id);
  const repository = {
    listClients,
    listConnections: async (id: string | null) => of(data.azure, id),
    listGraphConnections,
    listSubscriptions: async (id: string | null) => of(data.subs, id),
    listResources,
    getSyncStates: async () => ({ connections: [] }),
    saveClient,
    chooseSubscriptions,
    requestSync,
  } as unknown as EstateRepository;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repository}>
        <ScopeProvider storageKey="s">
          <Header />
          <main>
            <ConnectFlow consentAvailable={false} {...props} />
          </main>
        </ScopeProvider>
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const pick = async (name: RegExp) => fireEvent.click(await screen.findByRole("radio", { name }));
const tick = (name: RegExp | string) => fireEvent.click(screen.getByRole("checkbox", { name }));
const text = () => document.querySelector("main")!.textContent ?? "";
const step = () => document.querySelector('[aria-current="step"]')?.textContent;
const field = (label: string, from = screen as Pick<typeof screen, "getByLabelText">) =>
  from.getByLabelText(label) as HTMLInputElement;
const form = (name: string) => screen.findByRole("region", { name });
const permissions = () => screen.getByRole("region", { name: /^Required permissions/ });

/** Fills the form that is open; `whole` and `one` are its confirmations. */
async function fill({ whole = false, one = false, tenant = T1 } = {}) {
  await screen.findByLabelText("Tenant ID");
  for (const [label, value] of [
    ["Tenant ID", tenant],
    ["Client ID", APP],
    ["Client secret", SECRET],
  ] as const)
    fireEvent.change(field(label), { target: { value } });
  if (whole) tick(/may read this directory/);
  if (one) tick(/share one secret/);
}
/** Stores the connection as the server does, then answers. */
const stores =
  (answer: object, ...rows: ("azure" | "graph")[]) =>
  async () => {
    if (rows.includes("azure")) data.azure = [azure({ status: "pending" })];
    if (rows.includes("graph")) data.graph = [graph({ status: "pending" })];
    return answer;
  };

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  data = {
    clients: [
      { id: CLIENT, name: "Contoso", color: "#000", tags: [] },
      { id: OTHER, name: "Fabrikam", color: "#111", tags: [] },
    ],
    azure: [],
    graph: [],
    found: [],
    subs: [row("s1", "Production"), row("s2", "Sandbox")],
  };
  listClients.mockImplementation(async () => data.clients);
  listGraphConnections.mockImplementation(async (id) =>
    data.graph.filter((r) => !id || (r as { clientId: string }).clientId === id),
  );
  listResources.mockImplementation(async () => ({ total: data.found.length, rows: data.found }));
  chooseSubscriptions.mockResolvedValue();
  requestSync.mockResolvedValue();
  connectAzure.mockImplementation(
    stores(
      {
        ok: true,
        connectionId: AZ,
        next: "choose",
        syncQueued: false,
        capabilities: { inventory: available },
        subscriptions: [{ subscriptionId: "s1" }, { subscriptionId: "s2" }],
      },
      "azure",
    ),
  );
  connectGraph.mockImplementation(stores({ ok: true, ...graphAnswer }, "graph"));
  connectNew.mockImplementation(
    stores({ ok: true, azure: azureSide, graph: graphSide }, "azure", "graph"),
  );
  connectStored.mockImplementation(stores({ ok: true, graph: graphSide }, "graph"));
});

describe("the client", () => {
  it("is the one of the header and is not asked for again", async () => {
    show();
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeVisible();
    expect(screen.getByTestId("chosen-client")).toHaveTextContent("Contoso");
    expect(screen.queryByText("Choose a client")).toBeNull();
    expect(step()).toMatch(/Setup/);
  });

  it("with All clients it is chosen once, for the whole application, never by itself", async () => {
    show({}, { scope: null });
    expect(await screen.findByRole("heading", { name: "Choose a client" })).toBeVisible();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByTestId("scope")).toHaveTextContent("all");
    click("Fabrikam");
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeVisible();
    expect(screen.getByTestId("scope")).toHaveTextContent(OTHER);
    expect(screen.getByTestId("chosen-client")).toHaveTextContent("Fabrikam");
  });

  it("a link of a client makes it the client of the header", async () => {
    show({ client: CLIENT, see: "azure", direct: true }, { scope: OTHER });
    expect(await form("Azure")).toBeVisible();
    expect(screen.getByTestId("scope")).toHaveTextContent(CLIENT);
    expect(screen.getByTestId("chosen-client")).toHaveTextContent("Contoso");
  });

  it("a client in the address that the reader does not see is not named and not used", async () => {
    show({ client: HIDDEN, see: "directory", tenant: T2, direct: true }, { scope: null });
    expect(await screen.findByRole("heading", { name: "Choose a client" })).toBeVisible();
    expect(screen.queryByTestId("chosen-client")).toBeNull();
    click("Contoso");
    // What the link said belongs to that client, so nothing of it is used for this one.
    expect(await screen.findByRole("radio", { name: /^Microsoft Entra ID/ })).not.toBeChecked();
    expect(document.body.innerHTML).not.toContain(T2);
  });

  it("without any client the first one is created here and the flow goes on", async () => {
    data.clients = [];
    saveClient.mockImplementation(async ({ name }) => {
      const client = { id: CLIENT, name, color: "#000", tags: [] };
      data.clients = [client];
      return client;
    });
    show({}, { scope: null });
    expect(await screen.findByText("Create a client first")).toBeVisible();
    click("New client");
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "First" } });
    click("Create client");
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeVisible();
    expect(screen.getByTestId("chosen-client")).toHaveTextContent("First");
  });

  it("a failed list of clients is not shown as no client (CX-Z-05)", async () => {
    listClients.mockRejectedValueOnce(new Error("offline"));
    show({}, { scope: null });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this data");
    expect(screen.queryByText("Create a client first")).toBeNull();
    click("Try again");
    expect(await screen.findByRole("heading", { name: "Choose a client" })).toBeVisible();
  });

  it("another client in the header starts over: no credential, choice or tenant is carried", async () => {
    data.azure = [azure()];
    data.found = [ciam];
    show({ client: CLIENT, see: "directory", tenant: T2, direct: true });
    await form("Microsoft Entra ID");
    fireEvent.change(field("Client secret"), { target: { value: SECRET } });
    expect(field("Tenant ID").value).toBe(T2);
    click("Header: Fabrikam");
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).not.toBeChecked();
    expect(step()).toMatch(/Setup/);
    expect(screen.getByTestId("chosen-client")).toHaveTextContent("Fabrikam");
    for (const x of [SECRET, T2, "shoppers.example"])
      expect(document.body.innerHTML).not.toContain(x);
    // The address names the first client; it must not bring that one back.
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/app/connections/new"));
    expect(screen.getByTestId("scope")).toHaveTextContent(OTHER);
    for (const f of [connectAzure, connectGraph, connectNew]) expect(f).not.toHaveBeenCalled();
  });

  it("the result of one client is not shown for another", async () => {
    show({ see: "azure" });
    await pick(/^Azure resources/);
    click("Continue");
    await fill();
    click("Verify & connect");
    await screen.findByRole("checkbox", { name: "Production" });
    tick("Production");
    click("Header: Fabrikam");
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeVisible();
    expect(screen.queryByText("Production")).toBeNull();
    expect(screen.queryByRole("button", { name: /Sync/ })).toBeNull();
  });
});

describe("Setup", () => {
  it("only Azure: a role on the subscriptions, nothing about the directory", async () => {
    show();
    await screen.findByRole("radio", { name: /^Azure resources/ });
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByText("Choose a service.")).toBeVisible();
    await pick(/^Azure resources/);
    expect(screen.queryByRole("radio", { name: /App Registration/ })).toBeNull();
    click("Continue");
    await form("Azure");
    expect(step()).toMatch(/Authentication/);
    expect(permissions()).toHaveTextContent(/Reader/);
    expect(permissions()).toHaveTextContent(/Subscription-level access/);
    expect(permissions()).toHaveTextContent(/Never add Contributor or Owner/);
    expect(permissions()).not.toHaveTextContent(/Graph|consent/);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("only the directory: three permissions for the whole tenant, with admin consent", async () => {
    show();
    await pick(/^Microsoft Entra ID/);
    click("Continue");
    await form("Microsoft Entra ID");
    for (const p of ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"])
      expect(within(permissions()).getByText(p)).toBeVisible();
    expect(permissions()).toHaveTextContent(/Admin consent required · Tenant-wide access/);
    expect(permissions()).not.toHaveTextContent(/Reader/);
    // GR-02 stays open: no broader permission is asked for anywhere.
    expect(text()).not.toContain("User.Read.All");
    expect(screen.getByRole("checkbox", { name: /may read this directory/ })).not.toBeChecked();
  });

  it("both: one or two App Registrations is decided by the person, with what it means", async () => {
    show();
    await pick(/^Azure \+ Entra ID/);
    const one = screen.getByRole("radio", { name: /^One App Registration/ });
    expect(one).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /^Two App Registrations/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(text()).toMatch(/If it is exposed or expires, both are affected/);
    expect(text()).toMatch(/affects only its own service/);
    expect(text()).not.toMatch(/isolated/);
    await pick(/^One App/);
    click("Continue");
    await form("Azure + Entra ID");
    expect(screen.getAllByLabelText("Client secret")).toHaveLength(1);
    expect(permissions()).toHaveTextContent(/Reader.*User\.ReadBasic\.All/);
    // Back keeps the choice.
    click("Back");
    expect(await screen.findByRole("radio", { name: /^One App/ })).toBeChecked();
    await pick(/^Two App/);
    click("Continue");
    expect(await form("Azure")).toBeVisible();
    expect(await form("Microsoft Entra ID")).toBeVisible();
    expect(screen.getAllByLabelText("Client secret")).toHaveLength(2);
  });

  it("names what the client has, and adds only the missing service", async () => {
    data.azure = [azure()];
    show();
    await pick(/^Azure \+ Entra ID/);
    const has = screen.getByTestId("client-has");
    expect(within(has).getByRole("link", { name: "Contoso Azure (Azure)" })).toHaveAttribute(
      "href",
      `/app/connections?connection=${AZ}`,
    );
    expect(screen.getByText(/Only Microsoft Entra ID is added/)).toBeVisible();
    // The tenant of Azure is offered without a request to Microsoft.
    await pick(/Tenant of the Azure connection/);
    await pick(/^Use the one of Contoso Azure \(Azure\)/);
    click("Continue");
    expect(await screen.findByRole("heading", { name: "Add Microsoft Graph" })).toBeVisible();
    click("Back");
    await pick(/^A separate App Registration/);
    click("Continue");
    await form("Microsoft Entra ID");
    expect(field("Tenant ID").value).toBe(T1);
    expect(connectStored).not.toHaveBeenCalled();
  });

  it("a detected directory: named with its source and limits, never chosen by itself", async () => {
    data.azure = [azure()];
    data.graph = [graph()];
    data.found = [ciam];
    show();
    await pick(/^Microsoft Entra ID/);
    const found = await screen.findByRole("radio", { name: /^shoppers\.example/ });
    expect(found).not.toBeChecked();
    expect(screen.getByText("Choose a directory.")).toBeVisible();
    expect(text()).toMatch(/detected in Azure/);
    click(/How detection works/);
    expect(await screen.findByText(/This list can be incomplete/)).toBeVisible();
    // The connected directory is not offered again.
    expect(screen.queryByRole("radio", { name: /Tenant of the Azure connection/ })).toBeNull();
    fireEvent.click(found);
    // Another tenant cannot use the application of Azure's own tenant.
    expect(screen.queryByRole("radio", { name: /App Registration/ })).toBeNull();
    click("Continue");
    await form("Microsoft Entra ID");
    expect(field("Tenant ID").value).toBe(T2);
    expect(text()).toContain("shoppers.example");
    click("Back");
    await pick(/^Another directory/);
    click("Continue");
    await form("Microsoft Entra ID");
    expect(field("Tenant ID").value).toBe("");
  });

  it("Azure is added to a connected directory with its application or a separate one", async () => {
    data.graph = [graph()];
    show();
    await pick(/^Azure resources/);
    await pick(/^Use the one of Contoso staff/);
    click("Continue");
    expect(await screen.findByRole("heading", { name: "Add Azure" })).toBeVisible();
    // Azure has no whole-tenant question.
    expect(screen.queryByRole("checkbox", { name: /may read this directory/ })).toBeNull();
  });

  it("a failed list suggests nothing and can be repeated", async () => {
    listGraphConnections.mockRejectedValueOnce(new Error("offline"));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this data");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByTestId("client-has")).toBeNull();
    click("Try again");
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeVisible();
  });
});

describe("links that name the service", () => {
  it("a detected directory opens its form: its tenant is filled in, never more", async () => {
    data.azure = [azure()];
    data.graph = [graph()];
    data.found = [ciam];
    show({ client: CLIENT, see: "directory", tenant: T2, direct: true });
    await form("Microsoft Entra ID");
    expect(field("Tenant ID").value).toBe(T2);
    expect(field("Client ID").value).toBe("");
    expect(field("Client secret").value).toBe("");
    expect(screen.getByRole("checkbox", { name: /may read this directory/ })).not.toBeChecked();
    // Everything can still be chosen again.
    click("Back");
    expect(await screen.findByRole("radio", { name: /^Microsoft Entra ID/ })).toBeChecked();
  });

  it("the domain Azure names is the suggested name, until somebody writes another (H-01)", async () => {
    data.azure = [azure()];
    data.graph = [graph()];
    data.found = [ciam];
    show({ client: CLIENT, see: "directory", tenant: T2, direct: true });
    await form("Microsoft Entra ID");
    const name = () => field("Connection name").value;
    await waitFor(() => expect(name()).toBe("shoppers.example"));
    // Another tenant: the name does not stay behind.
    fireEvent.change(field("Tenant ID"), { target: { value: T1 } });
    await waitFor(() => expect(name()).toBe("Contoso Entra ID"));
    fireEvent.change(field("Connection name"), { target: { value: "Shop customers" } });
    fireEvent.change(field("Tenant ID"), { target: { value: T2 } });
    await waitFor(() => expect(text()).toMatch(/Customer directory/));
    expect(name()).toBe("Shop customers");
  });

  it("the name kept with a connection of the same tenant is suggested", async () => {
    data.azure = [azure({ externalTenantName: "contoso.example" })];
    data.graph = [graph()];
    show({ client: CLIENT, see: "directory", tenant: T2, direct: true });
    await form("Microsoft Entra ID");
    const name = () => field("Connection name").value;
    await waitFor(() => expect(name()).toBe("Contoso Entra ID"));
    fireEvent.change(field("Tenant ID"), { target: { value: T1 } });
    await waitFor(() => expect(name()).toBe("contoso.example"));
    expect(field("Connection name")).not.toHaveAccessibleDescription(/contoso\.onmicrosoft\.com/);
    fireEvent.change(field("Tenant ID"), { target: { value: T2 } });
    await waitFor(() => expect(name()).toBe("Contoso Entra ID"));
  });

  it("the name of a guest billing link is never suggested; what to write is", async () => {
    data.found = [
      {
        ...ciam,
        name: "guest-billing",
        providerType: "Microsoft.AzureActiveDirectory/guestUsages",
      },
    ];
    show({ client: CLIENT, see: "directory", tenant: T2, direct: true });
    await form("Microsoft Entra ID");
    await waitFor(() => expect(field("Tenant ID").value).toBe(T2));
    expect(field("Connection name").value).toBe("Contoso Entra ID");
    expect(field("Connection name")).toHaveAccessibleDescription(
      /its domain, such as contoso\.onmicrosoft\.com/,
    );
  });

  it("Add another directory asks only which one, not for the service", async () => {
    data.azure = [azure()];
    data.graph = [graph()];
    data.found = [ciam];
    show({ client: CLIENT, see: "directory", direct: true });
    expect(await screen.findByRole("radio", { name: /^shoppers\.example/ })).toBeVisible();
    expect(screen.queryByRole("radio", { name: /^Azure resources/ })).toBeNull();
  });

  it("nothing to decide: the form opens at once", async () => {
    show({ client: CLIENT, see: "directory", direct: true });
    expect(await form("Microsoft Entra ID")).toBeVisible();
  });

  it("a failed look at Azure does not stop the form and claims nothing", async () => {
    data.graph = [graph()];
    listResources.mockRejectedValue(new Error("x"));
    show({ client: CLIENT, see: "directory", direct: true });
    expect(await form("Microsoft Entra ID")).toBeVisible();
    expect(text()).not.toMatch(/No further director/);
  });

  it("an application that can be used again is still offered", async () => {
    data.graph = [graph()];
    show({ client: CLIENT, see: "azure", tenant: T1, direct: true });
    expect(
      await screen.findByRole("radio", { name: /^Use the one of Contoso staff/ }),
    ).toBeVisible();
    expect(screen.queryByRole("radio", { name: /^Azure resources/ })).toBeNull();
  });

  it("does not use a connection that cannot share, and says so", async () => {
    data.azure = [
      azure(),
      azure({ id: "a3", displayName: "Consent", authMethod: "multi_tenant_consent" }),
    ];
    data.graph = [graph()];
    show({ client: CLIENT, source: "a3" });
    expect(await screen.findByText(/application you came from cannot be used/)).toBeVisible();
    await pick(/^Azure resources/);
    expect(screen.queryByRole("radio", { name: /App Registration/ })).toBeNull();
  });
});

describe("Authentication", () => {
  const open = async (see: RegExp, apps?: RegExp) => {
    show();
    await pick(see);
    if (apps) await pick(apps);
    click("Continue");
  };

  it("checks the IDs before anything is sent", async () => {
    await open(/^Azure resources/);
    await fill({ tenant: "not-a-guid" });
    click("Verify & connect");
    expect(await screen.findByText("Enter a GUID")).toBeVisible();
    expect(field("Tenant ID")).toHaveAttribute("aria-invalid", "true");
    expect(connectAzure).not.toHaveBeenCalled();
  });

  it("does not send without the confirmation for the whole tenant", async () => {
    await open(/^Microsoft Entra ID/);
    await fill();
    click("Verify & connect");
    expect(
      await screen.findByText(/^Confirm that CloudLedger may read this directory/),
    ).toBeVisible();
    expect(connectGraph).not.toHaveBeenCalled();
    // One short question, and beside it who will see what is read.
    const agree = screen.getByRole("checkbox", {
      name: "I agree that CloudLedger may read this directory",
    });
    expect(agree).toHaveAccessibleDescription(
      /Owners, Administrators, Cloud Engineers and Security Analysts/,
    );
  });

  it("one application is not sent without both confirmations", async () => {
    await open(/^Azure \+ Entra ID/, /^One App/);
    await fill({ whole: true });
    click("Verify & connect");
    expect(await screen.findByText(/^Confirm that one secret is used for both/)).toBeVisible();
    expect(connectNew).not.toHaveBeenCalled();
  });

  it("says what the button does and that no synchronization starts", async () => {
    await open(/^Azure \+ Entra ID/, /^One App/);
    await form("Azure + Entra ID");
    expect(text()).toMatch(/Signs in to Microsoft/);
    expect(text()).toMatch(/at most three subscriptions/);
    expect(text()).toMatch(/Nothing is synced yet/);
  });

  it("a tenant that needs confirmation is sent again only after it, with the same codes", async () => {
    connectGraph.mockResolvedValueOnce({
      ok: false,
      error: "Confirm",
      confirm: [
        { code: "tenant_in_other_clients", text: "This tenant is already used by Two." },
        { code: "unseen_clients", text: "You see only some clients." },
      ],
    });
    await open(/^Microsoft Entra ID/);
    await fill({ whole: true });
    click("Verify & connect");
    expect(await screen.findByText("This tenant is already used by Two.")).toBeVisible();
    expect(screen.getByText("You see only some clients.")).toBeVisible();
    expect(screen.getByText(/Nothing was sent to Microsoft or saved yet/)).toBeVisible();
    // What is confirmed cannot be changed meanwhile.
    expect(field("Tenant ID")).toBeDisabled();
    expect(connectGraph).toHaveBeenCalledOnce();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & connect" }));
    await waitFor(() => expect(connectGraph).toHaveBeenCalledTimes(2));
    expect(connectGraph.mock.calls[1]![0]).toMatchObject({
      confirmed: ["tenant_in_other_clients", "unseen_clients"],
    });
  });

  it("going back to the details drops an earlier confirmation", async () => {
    connectGraph.mockResolvedValue({
      ok: false,
      error: "Confirm",
      confirm: [{ code: "other_tenant", text: "Different tenant." }],
    });
    await open(/^Microsoft Entra ID/);
    await fill({ whole: true });
    click("Verify & connect");
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & connect" }));
    await waitFor(() => expect(connectGraph).toHaveBeenCalledTimes(2));
    const back = await screen.findByRole("button", { name: "Change details" });
    await waitFor(() => expect(back).toBeEnabled());
    fireEvent.click(back);
    fireEvent.change(field("Tenant ID"), { target: { value: T2 } });
    click("Verify & connect");
    await waitFor(() => expect(connectGraph).toHaveBeenCalledTimes(3));
    expect(connectGraph.mock.calls[2]![0]).toMatchObject({ tenantId: T2, confirmed: [] });
  });

  it("a refusal is announced and stays on the form with the field marked", async () => {
    connectGraph.mockResolvedValue({
      ok: false,
      error: "Microsoft rejected the client secret.",
      field: "clientSecret",
    });
    await open(/^Microsoft Entra ID/);
    await fill({ whole: true });
    click("Verify & connect");
    await waitFor(() =>
      expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain(
        "Microsoft rejected the client secret.",
      ),
    );
    expect(field("Client secret")).toHaveAttribute("aria-invalid", "true");
    expect(field("Client secret").type).toBe("password");
    expect(step()).toMatch(/Authentication/);
  });

  it("both refused: the answer of each service is announced and nothing goes on", async () => {
    connectNew.mockResolvedValue({
      ok: false,
      error: "Nothing was saved.",
      field: "clientSecret",
      health: {
        azure: failedCheckHealth("azure", {
          reason: "secret",
          message: SIGN_IN_MESSAGE.credential_rejected,
        }),
        graph: failedCheckHealth("graph", {
          reason: "secret",
          message: SIGN_IN_MESSAGE.secret_rejected,
        }),
      },
    });
    await open(/^Azure \+ Entra ID/, /^One App/);
    await fill({ whole: true, one: true });
    click("Verify & connect");
    const alert = (await screen.findByTestId("access-azure")).closest('[role="alert"]')!;
    expect(alert).toHaveTextContent("Azure: Sign-in failed");
    expect(alert).toHaveTextContent("Microsoft Graph: Sign-in failed");
    expect(step()).toMatch(/Authentication/);
  });

  it("an already connected directory is refused in the form and nothing is sent", async () => {
    data.graph = [graph({ authMethod: "multi_tenant_consent" })];
    await open(/^Microsoft Entra ID/);
    await fill({ whole: true });
    click("Verify & connect");
    expect(
      await screen.findByText(/already has a connection for this directory: Contoso staff/),
    ).toBeVisible();
    expect(connectGraph).not.toHaveBeenCalled();
  });

  it("a stored application asks for no secret, and Graph for the whole tenant", async () => {
    data.azure = [azure()];
    show({ client: CLIENT, source: AZ });
    expect(await screen.findByRole("heading", { name: "Add Microsoft Graph" })).toBeVisible();
    expect(document.querySelector("input[type=password]")).toBeNull();
    tick(/share one secret/);
    click("Verify & connect Microsoft Graph");
    expect(
      await screen.findByText(/^Confirm that CloudLedger may read this directory/),
    ).toBeVisible();
    expect(connectStored).not.toHaveBeenCalled();
    tick(/may read this directory/);
    click("Verify & connect Microsoft Graph");
    await waitFor(() => expect(step()).toMatch(/Review/));
    expect(connectStored.mock.calls[0]![0]).toMatchObject({
      sourceId: AZ,
      wholeTenant: true,
      startSync: false,
    });
  });

  it("a disconnected connection of the same application continues with its name and data", async () => {
    data.azure = [azure()];
    data.graph = [graph({ status: "disabled", displayName: "Contoso before" })];
    show({ client: CLIENT, source: AZ });
    expect(await screen.findByRole("heading", { name: "Reconnect Microsoft Graph" })).toBeVisible();
    expect(screen.getByText(/Continues “Contoso before”/)).toBeVisible();
    expect(screen.queryByLabelText("Connection name")).toBeNull();
  });

  it("two applications: each is stored on its own, and the second can be left out", async () => {
    await open(/^Azure \+ Entra ID/, /^Two App/);
    const first = within(await form("Azure"));
    for (const [label, value] of [
      ["Tenant ID", T1],
      ["Client ID", APP],
      ["Client secret", SECRET],
    ] as const)
      fireEvent.change(field(label, first), { target: { value } });
    fireEvent.click(first.getByRole("button", { name: "Verify & connect" }));
    expect(await screen.findByText("Azure connected")).toBeVisible();
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(connectGraph).not.toHaveBeenCalled();
    expect(field("Client secret").value).toBe("");
    // The stored connection cannot be undone by going back.
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    click(/^Continue without Microsoft Entra ID/);
    await waitFor(() => expect(step()).toMatch(/Review/));
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("two applications at once: the later answer does not replace the earlier one", async () => {
    const answers: Record<string, () => void> = {};
    const held = (name: string, action: typeof connectAzure) => {
      const now = action.getMockImplementation()!;
      action.mockImplementation(
        (...a) =>
          new Promise((r) => (answers[name] = () => void Promise.resolve(now(...a)).then(r))),
      );
    };
    held("azure", connectAzure);
    held("graph", connectGraph);
    await open(/^Azure \+ Entra ID/, /^Two App/);
    for (const name of ["Azure", "Microsoft Entra ID"]) {
      const f = within(await form(name));
      for (const [label, value] of [
        ["Tenant ID", name === "Azure" ? T1 : T2],
        ["Client ID", APP],
        ["Client secret", SECRET],
      ] as const)
        fireEvent.change(field(label, f), { target: { value } });
      if (name !== "Azure")
        fireEvent.click(f.getByRole("checkbox", { name: /may read this directory/ }));
      fireEvent.click(f.getByRole("button", { name: "Verify & connect" }));
    }
    await waitFor(() => expect(Object.keys(answers)).toHaveLength(2));
    // A request is on its way: neither back nor on without its answer.
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    answers.graph!();
    expect(await screen.findByText("Microsoft Entra ID connected")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Continue without Azure/ })).toBeDisabled();
    answers.azure!();
    await waitFor(() => expect(step()).toMatch(/Review/));
    expect(await screen.findByRole("region", { name: "Azure" })).toBeVisible();
    expect(await screen.findByRole("region", { name: "Microsoft Graph" })).toBeVisible();
    expect(toast.success).toHaveBeenCalledWith("Azure connected for Contoso", expect.anything());
  });

  it("two applications in two tenants: the review names each of them", async () => {
    connectGraph.mockImplementation(async () => {
      data.graph = [graph({ status: "pending", externalTenantId: T2 })];
      return { ok: true, ...graphAnswer };
    });
    await open(/^Azure \+ Entra ID/, /^Two App/);
    for (const name of ["Azure", "Microsoft Entra ID"]) {
      const f = within(await form(name));
      for (const [label, value] of [
        ["Tenant ID", name === "Azure" ? T1 : T2],
        ["Client ID", APP],
        ["Client secret", SECRET],
      ] as const)
        fireEvent.change(field(label, f), { target: { value } });
      if (name !== "Azure")
        fireEvent.click(f.getByRole("checkbox", { name: /may read this directory/ }));
      fireEvent.click(f.getByRole("button", { name: "Verify & connect" }));
    }
    await waitFor(() => expect(step()).toMatch(/Review/));
    const summary = within(await screen.findByTestId("review-summary"));
    expect(await summary.findByText("Confirmed tenant, Azure")).toBeVisible();
    expect(await summary.findByText("Confirmed tenant, Entra ID")).toBeVisible();
    expect(summary.queryByText("Confirmed tenant")).toBeNull();
  });

  it("while the consent is prepared the other half cannot be left", async () => {
    show({ consentAvailable: true });
    await pick(/^Azure \+ Entra ID/);
    await pick(/^Two App/);
    click("Continue");
    const azureForm = within(await form("Azure"));
    fireEvent.click(azureForm.getByRole("radio", { name: /^Administrator consent/ }));
    let answer = (_: object) => {};
    consent.mockImplementation(() => new Promise((r) => (answer = r)));
    fireEvent.click(azureForm.getByRole("button", { name: /^Continue to Microsoft/ }));
    await waitFor(() => expect(consent).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    answer({ ok: false, error: "Consent could not be prepared." });
    expect(await screen.findByText("Consent could not be prepared.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
  });

  it("administrator consent is offered only where it is configured, and asks for no secret", async () => {
    const { unmount } = show({ client: CLIENT, see: "azure", direct: true });
    await form("Azure");
    expect(screen.queryByRole("radio", { name: /^Administrator consent/ })).toBeNull();
    unmount();
    consent.mockResolvedValue({ ok: false, error: "Consent could not be prepared." });
    show({ client: CLIENT, see: "azure", direct: true, consentAvailable: true });
    await pick(/^Administrator consent/);
    expect(screen.queryByLabelText("Client secret")).toBeNull();
    click(/^Continue to Microsoft/);
    expect(await screen.findByText("Consent could not be prepared.")).toBeVisible();
    expect(consent.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT, thenDirectory: false });
    expect(connectAzure).not.toHaveBeenCalled();
  });

  it("a consent that failed says why, in the first step", async () => {
    show({ see: "azure", consentError: "denied" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Administrator consent was not granted. Nothing was connected.",
    );
    expect(await screen.findByRole("radio", { name: /^Azure resources/ })).toBeChecked();
  });
});

describe("Review & Sync", () => {
  const summary = () => screen.getByTestId("review-summary");
  const connect = async (see: RegExp, apps?: RegExp) => {
    show();
    await pick(see);
    if (apps) await pick(apps);
    click("Continue");
    await fill({ whole: see.source !== "^Azure resources", one: !!apps });
    click("Verify & connect");
    await waitFor(() => expect(step()).toMatch(/Review/));
  };

  it("Azure: nothing is selected, and only Save & Sync reads what was chosen", async () => {
    await connect(/^Azure resources/);
    expect(await screen.findByRole("checkbox", { name: "Production" })).not.toBeChecked();
    expect(connectAzure.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT, tenantId: T1 });
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(screen.getByTestId("subscriptions-waiting")).toHaveTextContent(
      "2 subscriptions found. Nothing is read before you choose.",
    );
    // Without a choice there is nothing to synchronize.
    expect(screen.queryByRole("button", { name: "Save & Sync" })).toBeNull();
    tick("Production");
    expect(summary()).toHaveTextContent("Contoso");
    expect(summary()).toHaveTextContent("1 subscription, 1 not monitored");
    expect(summary()).toHaveTextContent("Require approval");
    expect(chooseSubscriptions).not.toHaveBeenCalled();
    expect(requestSync).not.toHaveBeenCalled();
    click("Save & Sync");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/app/connections"));
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({
      monitored: ["s1"],
      seen: { s1: "waiting", s2: "waiting" },
      newSubscriptions: "ask",
    });
    expect(requestSync.mock.calls).toEqual([[AZ]]);
    // Queued is not synchronized.
    expect(toast.success).toHaveBeenLastCalledWith("1 subscription monitored", {
      description: "The sync is queued.",
    });
  });

  it("both: one action for both services, and neither was read before it", async () => {
    await connect(/^Azure \+ Entra ID/, /^One App/);
    expect(connectNew.mock.calls[0]![0]).toMatchObject({ startSync: false, sharedIdentity: true });
    await screen.findByRole("checkbox", { name: "Sandbox" });
    tick("Sandbox");
    expect(summary()).toHaveTextContent("Users, groups, app registrations, enterprise apps");
    for (const name of ["Azure", "Microsoft Graph"])
      expect(screen.getByRole("region", { name })).toHaveTextContent("Confirmed");
    expect(text()).not.toMatch(/\bSynced\b/);
    expect(requestSync).not.toHaveBeenCalled();
    click("Save & Sync");
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(requestSync.mock.calls).toEqual([[AZ], [GR]]);
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({ monitored: ["s2"] });
  });

  it("both, without a subscription: only the directory is read, and it is said", async () => {
    await connect(/^Azure \+ Entra ID/, /^One App/);
    await screen.findByRole("checkbox", { name: "Sandbox" });
    expect(summary()).toHaveTextContent("Nothing selected, nothing is read");
    click("Save & Sync");
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(requestSync.mock.calls).toEqual([[GR]]);
  });

  it("can be saved without starting anything", async () => {
    await connect(/^Azure \+ Entra ID/, /^One App/);
    await screen.findByRole("checkbox", { name: "Production" });
    tick("Production");
    click("Save without sync");
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(chooseSubscriptions).toHaveBeenCalledOnce();
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("one refused request does not stop the other and is reported", async () => {
    requestSync.mockImplementation(async (id) => {
      if (id === AZ) throw new Error("Limit reached.");
    });
    await connect(/^Azure \+ Entra ID/, /^One App/);
    await screen.findByRole("checkbox", { name: "Production" });
    tick("Production");
    click("Save & Sync");
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/not every sync was queued/), {
      description: "Limit reached.",
    });
    expect(requestSync.mock.calls).toEqual([[AZ], [GR]]);
  });

  it("the directory alone: the first read starts only with Start sync", async () => {
    connectGraph.mockImplementation(
      stores(
        {
          ok: true,
          ...graphAnswer,
          sources: { ...graphAnswer.sources, directory_groups: refused },
        },
        "graph",
      ),
    );
    await connect(/^Microsoft Entra ID/);
    expect(connectGraph.mock.calls[0]![0]).toMatchObject({ tenantId: T1, startSync: false });
    // What Microsoft refused is said here, per list.
    expect(await screen.findByTestId("check-group")).toHaveTextContent(
      "Needs Group.ReadBasic.All.",
    );
    expect(screen.getByRole("region", { name: "Microsoft Graph" })).toHaveTextContent(
      "Missing permission or consent",
    );
    expect(screen.getByRole("link", { name: "Not now" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
    expect(requestSync).not.toHaveBeenCalled();
    click("Start sync");
    await waitFor(() => expect(requestSync.mock.calls).toEqual([[GR]]));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/app/connections"));
  });

  it("missing consent: Azure goes on, Graph names causes and what to check", async () => {
    connectNew.mockImplementation(
      stores(
        {
          ok: true,
          azure: azureSide,
          graph: {
            connected: false,
            error: "Microsoft refused every list.",
            health: failedCheckHealth("graph", {
              reason: "permission",
              message: "Microsoft refused every list.",
            }),
          },
        },
        "azure",
      ),
    );
    await connect(/^Azure \+ Entra ID/, /^One App/);
    const side = within(await screen.findByRole("region", { name: "Microsoft Graph" }));
    expect(side.getByText("Not connected")).toBeVisible();
    expect(side.getByText(/Missing permission or consent/)).toBeVisible();
    expect(side.getByText("Possible causes")).toBeVisible();
    expect(side.getByText("What you can check")).toBeVisible();
    expect(side.getByText(/the secret is not entered again/)).toBeVisible();
    // Only what was connected is announced and offered.
    expect(toast.success).toHaveBeenCalledWith("Azure connected for Contoso", expect.anything());
    expect(summary()).not.toHaveTextContent("Microsoft Entra ID");
    await screen.findByRole("checkbox", { name: "Production" });
    tick("Production");
    click("Save & Sync");
    await waitFor(() => expect(requestSync.mock.calls).toEqual([[AZ]]));
  });

  it("no subscription returned: the role is named and the list can be read again", async () => {
    data.subs = [];
    await connect(/^Azure resources/);
    expect(await screen.findByTestId("no-subscriptions")).toHaveTextContent(/Reader role/);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Look for subscriptions" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Sync/ })).toBeNull();
  });

  it("the focus follows the steps", async () => {
    await connect(/^Azure resources/);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Step 3 of 3: Review & Sync" })).toHaveFocus(),
    );
  });
});

describe("limits", () => {
  it.each(["viewer", "cloud_engineer", "security_analyst", "finance"] as const)(
    "%s cannot start",
    async (role) => {
      show({ client: CLIENT, see: "azure", direct: true }, { role });
      expect(screen.getByText("You cannot connect tenants")).toBeVisible();
      await act(async () => {});
      expect(screen.queryByRole("radio")).toBeNull();
      expect(screen.queryByLabelText("Client secret")).toBeNull();
    },
  );

  it("a demo workspace connects nothing", async () => {
    show({}, { isDemo: true });
    expect(screen.getByText("Not available in a demo workspace")).toBeVisible();
    await act(async () => {});
    expect(screen.queryByRole("radio")).toBeNull();
  });
});
