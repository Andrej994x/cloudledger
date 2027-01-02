import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import type {
  CapabilityStatus,
  Connection,
  GraphConnection,
  Subscription,
} from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";
import { client, connection } from "../factories";

/**
 * Connections as Client → Tenant → Azure and Microsoft Graph (owner request 2026-12-26). The
 * main case is one client with two directories and a subscription that pays for the second one.
 */
const setClientId = vi.fn();
const setRefinement = vi.fn();
const push = vi.fn();
let query = "";
const watching = new Set<() => void>();
/** The address changes like in the browser, so that details open where a row opens them. */
const replace = vi.fn((url: string) => {
  query = url.split("?")[1] ?? "";
  for (const f of watching) f();
});
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  return {
    useRouter: () => ({ replace, push }),
    usePathname: () => "/app/connections",
    useSearchParams: () => {
      const now = useSyncExternalStore(
        (f) => {
          watching.add(f);
          return () => watching.delete(f);
        },
        () => query,
      );
      return useMemo(() => new URLSearchParams(now), [now]);
    },
  };
});
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => ({
    clientId: null,
    subscriptionId: null,
    projectId: null,
    environmentId: null,
    setClientId,
    setRefinement,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const { ConnectionsPage } = await import("@/features/connections/connections-page");

const CLIENT = "00000000-0000-4000-8000-0000000000c1";
const STAFF = "00000000-0000-4000-8000-0000000000a1";
const SHOPPERS = "00000000-0000-4000-8000-0000000000a2";
const at = new Date(Date.now() - 3_600_000).toISOString();
const read = { status: "available", checkedAt: at, lastCompleteAt: at } as const;
const lists = {
  directory_users: read,
  directory_groups: read,
  directory_applications: read,
  directory_service_principals: read,
  directory_application_owners: read,
  directory_service_principal_owners: read,
  directory_granted_permissions: read,
  directory_federated_credentials: read,
  directory_group_members: read,
};
const azure = (o: Partial<Connection> = {}) =>
  connection({
    id: "a1",
    clientId: CLIENT,
    displayName: "Production estate",
    externalTenantId: STAFF,
    status: "active",
    isSynthetic: false,
    lastSyncAt: at,
    lastSuccessfulSyncAt: at,
    capabilities: { inventory: read },
    newSubscriptions: "ask",
    ...o,
  });
const graph = (o: Partial<GraphConnection> = {}) =>
  ({
    ...azure(),
    id: "g1",
    provider: "microsoft_graph",
    displayName: "Staff directory",
    capabilities: lists,
    permissionCheck: null,
    ...o,
  }) as GraphConnection;
const sub = (o: Partial<Subscription> = {}) =>
  ({
    id: "s1",
    clientId: CLIENT,
    connectionId: "a1",
    provider: "azure",
    externalId: "00000000-0000-4000-8000-0000000000e1",
    displayName: "Main subscription",
    state: "Enabled",
    tenantId: STAFF,
    isSelected: true,
    choice: "person",
    lastSyncAt: at,
    ...o,
  }) as Subscription;
/** The customer directory, as a resource of the subscription that pays for it. */
const linked = {
  id: "r1",
  clientId: CLIENT,
  name: "shoppers.example",
  providerType: "Microsoft.AzureActiveDirectory/ciamDirectories",
  properties: { tenantId: SHOPPERS },
  lastSeenAt: at,
  deletedAt: null,
  missingSince: null,
};
const counts = { user: 52, group: 7, application: 0, service_principal: 31 };

let data: {
  azure: () => Promise<Connection[]>;
  graph: () => Promise<GraphConnection[]>;
  subs: () => Promise<Subscription[]>;
  resources: () => Promise<object>;
  jobs: object[];
};
const listResources = vi.fn();
const never = () => new Promise<never>(() => {});
const fails = () => Promise.reject(new Error("offline"));

function show(role: Role = "owner", more: Partial<EstateRepository> = {}) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (of: Role) => tree(of, more, queries);
  const view = render(page(role));
  return { ...view, as: (of: Role) => view.rerender(page(of)) };
}
function tree(role: Role, more: Partial<EstateRepository>, queries: QueryClient) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo: false, settings: { stale_after_hours: 48 } },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role,
    permissions: ROLE_PERMISSIONS[role],
    clientAccess: "all",
    memberships: [],
  } as unknown as Workspace;
  const repository = {
    listClients: async () => [client({ id: CLIENT, name: "Contoso Ltd" })],
    listConnections: () => data.azure(),
    listGraphConnections: () => data.graph(),
    listSubscriptions: () => data.subs(),
    getSyncStates: async () => ({ connections: data.jobs }),
    listSyncJobs: async () => ({ rows: [], total: 0 }),
    listResources,
    directoryCounts: async () => new Map([["g1", counts]]),
    ...more,
  } as unknown as EstateRepository;
  return (
    <QueryClientProvider client={queries}>
      <WorkspaceProvider workspace={workspace} repository={repository}>
        <ConnectionsPage />
      </WorkspaceProvider>
    </QueryClientProvider>
  );
}
const tenant = async (id: string) => within(await screen.findByTestId(`tenant-${id}`));
const service = (t: ReturnType<typeof within>, name: string) =>
  within(t.getByRole("region", { name: new RegExp(`^${name} of `) }));

beforeEach(() => {
  vi.clearAllMocks();
  query = "";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  data = {
    azure: async () => [azure()],
    graph: async () => [graph()],
    subs: async () => [sub()],
    resources: async () => ({ total: 1, rows: [linked] }),
    jobs: [],
  };
  listResources.mockImplementation(() => data.resources());
});

describe("one client, two directories, one subscription that pays for the second", () => {
  it("each tenant has its own Azure and Microsoft Graph", async () => {
    show();
    expect(await screen.findByRole("heading", { level: 2, name: /Contoso Ltd/ })).toBeVisible();
    const staff = await tenant(STAFF);
    expect(service(staff, "Azure Infrastructure").getByText("Production estate")).toBeVisible();
    expect(service(staff, "Microsoft Graph").getByText("Staff directory")).toBeVisible();

    const shoppers = await tenant(SHOPPERS);
    expect(shoppers.getByRole("heading", { level: 3 })).toHaveTextContent("shoppers.example");
    // The subscription that pays for it is not one of its own.
    expect(shoppers.queryByRole("region", { name: /^Azure Infrastructure/ })).toBeNull();
    expect(shoppers.queryByText("Main subscription")).toBeNull();
    expect(shoppers.queryByRole("link", { name: /^Connect Azure/ })).toBeNull();
    const directory = service(shoppers, "Microsoft Graph");
    expect(directory.getByTestId("service-state")).toHaveTextContent("Not connected");
    expect(directory.getByText("Found in Azure. Nothing was read from it.")).toBeVisible();
    expect(shoppers.getByTestId("directory-type")).toHaveTextContent("Customer");
    expect(staff.getByTestId("directory-type")).toHaveTextContent("Workforce");
    // The link names the client, the service and the tenant, so none of them is asked for again.
    expect(
      directory.getByRole("link", { name: "Connect Microsoft Graph for shoppers.example" }),
    ).toHaveAttribute(
      "href",
      `/app/connections/new?client=${CLIENT}&see=directory&tenant=${SHOPPERS}&direct=1`,
    );
    // Where it was found and what the billing link means is one click away.
    fireEvent.click(shoppers.getByRole("button", { name: /^About/ }));
    expect(await screen.findByTestId("billing-link")).toHaveTextContent(
      /gives no access to the directory/,
    );
    expect(document.body).toHaveTextContent(/Azure inventory, resource type .*ciamDirectories/);
    // Nothing is said when there is nothing to do about it.
    expect(screen.queryByTestId("discovery-note")).toBeNull();
  });

  it("that further directories could not be checked is said", async () => {
    data.resources = fails;
    show();
    expect(await screen.findByTestId("discovery-note")).toHaveTextContent(
      "Whether Azure names further directories could not be checked.",
    );
  });

  it("a directory of unknown type is not offered an Azure connection as a matter of course (C-15)", async () => {
    data.azure = async () => [];
    data.resources = async () => ({ total: 0, rows: [] });
    show();
    const staff = await tenant(STAFF);
    await waitFor(() =>
      expect(staff.getByTestId("directory-type")).toHaveTextContent("Type not known"),
    );
    expect(
      service(staff, "Azure Infrastructure").getByText(/A customer directory has none/),
    ).toBeVisible();
  });

  it("the row says that data is missing, and the details say which (no numbers in the row)", async () => {
    data.graph = async () => [
      graph({
        capabilities: {
          ...lists,
          directory_groups: { status: "missing_permission", checkedAt: at },
          directory_service_principals: { status: "unknown" },
        },
      }),
    ];
    show();
    const card = within(await screen.findByTestId("graph-connection-g1"));
    expect(card.getByTestId("connection-status")).toHaveTextContent("Connected");
    expect(card.getByTestId("data-notice")).toHaveTextContent("Data incomplete.");
    // Not a number of objects, lists or sources, for any role.
    expect(document.body).not.toHaveTextContent(/up to date|Access last confirmed/);
    for (const n of ["52", "7", "31", "0"]) expect(card.queryByText(n)).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "See what" }));
    const details = within(await screen.findByRole("dialog"));
    expect(details.getByRole("tab", { name: "Data sets" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(details.getByTestId("source-directory_groups")).toHaveTextContent("Unavailable");
    expect(details.getByTestId("source-directory_service_principals")).toHaveTextContent(
      "Not read yet",
    );
  });

  it("old data is said with the age that counts as old, and nothing when all is well", async () => {
    const old = new Date(Date.now() - 80 * 3_600_000).toISOString();
    const stale = { status: "available", checkedAt: old, lastCompleteAt: old } as const;
    data.graph = async () => [
      graph({ capabilities: Object.fromEntries(Object.keys(lists).map((k) => [k, stale])) }),
    ];
    show();
    const card = within(await screen.findByTestId("graph-connection-g1"));
    expect(card.getByTestId("data-notice")).toHaveTextContent("Data older than 48 hours.");
  });

  it.each<[string, CapabilityStatus | undefined, string]>([
    [
      "refused",
      { status: "missing_permission", checkedAt: at },
      "Microsoft refused access. Needed: Group.ReadBasic.All.",
    ],
    ["read in part", { status: "partial", checkedAt: at, message: "No answer" }, "Partly read"],
    ["never read", undefined, "Not read yet"],
  ])("group members %s: incomplete, although every list was read", async (_what, state, said) => {
    data.graph = async () => [
      graph({ capabilities: { ...lists, directory_group_members: state } }),
    ];
    show();
    const card = within(await screen.findByTestId("graph-connection-g1"));
    expect(card.getByTestId("data-notice")).toHaveTextContent("Data incomplete.");
    expect(card.queryByTestId("limits-notice")).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "See what" }));
    const details = within(await screen.findByRole("dialog"));
    const line = details.getByTestId("source-directory_group_members");
    expect(line).not.toHaveTextContent("Up to date");
    fireEvent.click(within(line).getByRole("button", { name: /^View details/ }));
    const more = screen.getByRole("dialog", { name: "Group members" });
    expect(more.textContent!.replace(/\s+/g, " ")).toContain(said);
    expect(more).not.toHaveTextContent("Read completely");
  });

  it("a documented limit is said quietly, without a number, and never as a complete read (D1)", async () => {
    data.graph = async () => [
      graph({
        capabilities: {
          ...lists,
          directory_group_members: {
            status: "partial",
            checkedAt: at,
            limitedAt: at,
          },
        },
      }),
    ];
    show();
    const card = within(await screen.findByTestId("graph-connection-g1"));
    expect(card.getByTestId("limits-notice")).toHaveTextContent(
      "group members can be incomplete. See why",
    );
    expect(card.getByTestId("limits-notice").textContent).not.toMatch(/\d/);
    expect(card.queryByTestId("data-notice")).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "See why" }));
    const details = within(await screen.findByRole("dialog"));
    const line = details.getByTestId("source-directory_group_members");
    expect(line).toHaveTextContent("With limits");
    expect(line).not.toHaveTextContent(/complete|up to date/i);
    fireEvent.click(within(line).getByRole("button", { name: /^View details/ }));
    const more = screen.getByRole("dialog", { name: "Group members" });
    expect(more).toHaveTextContent("Read with limits");
    expect(more).toHaveTextContent(
      "Members can be missing: Microsoft leaves service principals out of the list of one group and does not return hidden members, and a list of more than 50,000 is not collected.",
    );
    expect(more).toHaveTextContent("Last complete readNone yet");
    expect(more).not.toHaveTextContent("Read completely");
  });

  it("a failure after a read with limits: what stays is not called a complete read", async () => {
    data.graph = async () => [
      graph({
        capabilities: {
          ...lists,
          directory_group_members: {
            status: "error",
            checkedAt: at,
            limitedAt: new Date(Date.parse(at) - 3_600_000).toISOString(),
            message: "HTTP 503",
          },
        },
      }),
    ];
    show();
    const card = within(await screen.findByTestId("graph-connection-g1"));
    fireEvent.click(card.getByRole("button", { name: /^Details/ }));
    const state = within(await screen.findByRole("dialog")).getByTestId("data-state");
    fireEvent.click(within(state).getByRole("button"));
    const text = "The latest attempt did not complete. What was read before stays visible.";
    expect(await screen.findByText(new RegExp(text))).toBeInTheDocument();
  });

  describe("how many records each data set has (C-16)", () => {
    const numbers = (returned: number) => ({
      directory_users: { jobId: "j1", at, returned, incomplete: false },
    });
    const open = async () => {
      const card = within(await screen.findByTestId("graph-connection-g1"));
      fireEvent.click(card.getByRole("button", { name: /^Details/ }));
      const details = within(await screen.findByRole("dialog"));
      fireEvent.mouseDown(details.getByRole("tab", { name: "Data sets" }), { button: 0 });
      return within(await details.findByTestId("source-directory_users"));
    };

    it("is asked for in the details only, and never shown in the row", async () => {
      const directoryReadNumbers = vi.fn(async () => numbers(5217));
      show("owner", { directoryReadNumbers });
      const card = within(await screen.findByTestId("graph-connection-g1"));
      expect(directoryReadNumbers).not.toHaveBeenCalled();
      const users = await open();
      expect((await users.findAllByText(/5,217/)).length).toBeGreaterThan(0);
      expect(directoryReadNumbers).toHaveBeenCalledWith("g1");
      expect(screen.getByTestId("source-directory_groups")).toHaveTextContent("Unknown");
      expect(card.queryByText(/5,217/)).toBeNull();
    });

    it("a member without Identity causes no request and is told why there is none", async () => {
      const directoryReadNumbers = vi.fn(async () => numbers(5217));
      show("viewer", { directoryReadNumbers });
      expect((await open()).getAllByText("No access").length).toBeGreaterThan(0);
      expect(directoryReadNumbers).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: /^About this data/ }));
      expect(screen.getByRole("dialog", { name: "Data sets" })).toHaveTextContent(
        "Your role does not include their number.",
      );
    });

    it("what was loaded is not shown after the role was changed", async () => {
      const view = show("owner", { directoryReadNumbers: async () => numbers(5217) });
      expect((await (await open()).findAllByText(/5,217/)).length).toBeGreaterThan(0);
      view.as("viewer");
      expect(document.body).not.toHaveTextContent("5,217");
    });

    it("that they could not be loaded is not a zero", async () => {
      show("owner", { directoryReadNumbers: fails });
      const users = await open();
      expect((await users.findAllByText(/Not loaded/)).length).toBeGreaterThan(0);
    });
  });

  it("all is well: no notice at all", async () => {
    show();
    const card = within(await screen.findByTestId("graph-connection-g1"));
    expect(card.queryByTestId("data-notice")).toBeNull();
    expect(card.queryByTestId("limits-notice")).toBeNull();
    expect(card.getByRole("link", { name: /^Identity of / })).toHaveAttribute(
      "href",
      "/app/identity?connection=g1",
    );
  });

  it("a member without Identity sees no directory that is not connected, and no numbers", async () => {
    show("viewer");
    await tenant(STAFF);
    expect(screen.queryByTestId(`tenant-${SHOPPERS}`)).toBeNull();
    expect(listResources).not.toHaveBeenCalled();
    expect(screen.queryByText("52")).toBeNull();
    expect(document.body).not.toHaveTextContent("shoppers.example");
    expect(screen.queryByRole("link", { name: /Connect/ })).toBeNull();
  });
});

describe("one service does not speak for the other", () => {
  it("a failed synchronization of Azure leaves the directory as it is", async () => {
    data.jobs = [
      {
        connectionId: "a1",
        active: [],
        capabilities: {},
        lastFinished: { status: "failed", kind: "full", finishedAt: at },
      },
      {
        connectionId: "g1",
        active: [],
        capabilities: {},
        lastFinished: { status: "succeeded", kind: "full", finishedAt: at },
      },
    ];
    show();
    const a = within(await screen.findByTestId("azure-connection-a1"));
    const g = within(await screen.findByTestId("graph-connection-g1"));
    // The sync failed; the connection itself is accepted and earlier data stays.
    await waitFor(() => expect(a.getByTestId("last-sync")).toHaveTextContent(/^Failed · /));
    expect(a.getByTestId("connection-status")).toHaveTextContent("Connected");
    expect(g.getByTestId("last-sync")).toHaveTextContent(/^Succeeded · /);
    expect(g.getByTestId("connection-status")).toHaveTextContent("Connected");
  });

  it("a list that could not be loaded is unknown, not absent; the other one stays", async () => {
    data.azure = fails;
    show();
    const staff = await tenant(STAFF);
    expect(service(staff, "Azure Infrastructure").getByTestId("service-state")).toHaveTextContent(
      "Unknown",
    );
    expect(service(staff, "Microsoft Graph").getByText("Staff directory")).toBeVisible();
    expect(screen.getByRole("region", { name: "Azure connections" })).toBeVisible();
    expect(document.body).not.toHaveTextContent("No Azure connection signs in");
    expect(screen.getByTestId("discovery-note")).toHaveTextContent(/could not be checked/);
  });

  it("while a list loads nothing is said to be missing", async () => {
    data.graph = never;
    show();
    const staff = await tenant(STAFF);
    const g = service(staff, "Microsoft Graph");
    expect(g.queryByTestId("service-state")).toBeNull();
    expect(g.getByRole("status")).toBeInTheDocument();
  });

  it("nothing at all: an empty state only after both lists were read", async () => {
    data.azure = async () => [];
    data.graph = async () => [];
    data.resources = async () => ({ total: 0, rows: [] });
    show();
    expect(await screen.findByText("No connections yet")).toBeVisible();
    expect(screen.queryByTestId("discovery-note")).toBeNull();
    // One action, and no table or tab without anything in it.
    expect(screen.getAllByRole("link", { name: "Add connection" })).toHaveLength(1);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("the history stays within reach when no list could be loaded", async () => {
    data.azure = fails;
    data.graph = fails;
    show();
    expect(await screen.findByRole("tab", { name: "Sync history" })).toBeVisible();
    expect(screen.queryByText("No connections yet")).toBeNull();
  });
});

describe("synchronizing", () => {
  const job = (o: object) => ({
    connectionId: "a1",
    capabilities: {},
    lastFinished: null,
    active: [{ kind: "full", trigger: "manual", runAfter: at, progress: 0, ...o }],
  });
  const row = async () => within(await screen.findByTestId("azure-connection-a1"));

  it("queued is not reading, and the button says why it cannot be used", async () => {
    data.jobs = [job({ status: "queued" })];
    show();
    const a = await row();
    await waitFor(() => expect(a.getByTestId("sync-activity")).toBeVisible());
    expect(a.getByTestId("connection-status")).toHaveTextContent("Connected");
    const button = a.getByRole("button", {
      name: "Sync now: Production estate, Azure Infrastructure",
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("A sync is already queued.");
    expect(button).toHaveTextContent("Queued");
    expect(a.getByTestId("sync-activity")).toHaveTextContent("Waiting to start");
    expect(a.queryByRole("progressbar")).toBeNull();
    // The directory has no job, so its button can be used.
    const g = within(screen.getByTestId("graph-connection-g1"));
    expect(g.getByRole("button", { name: /^Sync now/ })).toBeEnabled();
  });

  it("a running one shows its progress", async () => {
    data.jobs = [job({ status: "running", progress: 40, stage: "Reading inventory" })];
    show();
    const a = await row();
    await waitFor(() =>
      expect(a.getByTestId("sync-activity")).toHaveTextContent("Reading inventory"),
    );
    expect(a.getByRole("progressbar")).toBeVisible();
    expect(a.getByRole("button", { name: /^Sync now/ })).toHaveTextContent("Syncing…");
    // What it had before is said beside it, not as a problem of now.
    expect(a.queryByTestId("data-notice")).toBeNull();
  });

  it("before the choice there is nothing to synchronize, only the choice", async () => {
    data.subs = async () => [sub({ isSelected: false, choice: "waiting" })];
    data.azure = async () => [azure({ lastSuccessfulSyncAt: null, capabilities: {} })];
    show();
    const a = await row();
    await waitFor(() =>
      expect(a.getByTestId("connection-status")).toHaveTextContent("Awaiting selection"),
    );
    expect(a.queryByRole("button", { name: /^Sync now/ })).toBeNull();
    expect(a.getByRole("button", { name: "Choose subscriptions" })).toBeVisible();
  });

  it("the history is a view of its own", async () => {
    show();
    await row();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("tab", { name: "Sync history" })).toBeVisible();
  });

  it("the history and the buttons name the service of connections with one name (D2)", async () => {
    data.azure = async () => [azure({ displayName: "Contoso Production" })];
    data.graph = async () => [graph({ displayName: "Contoso Production" })];
    const run = (id: string, connectionId: string, kind: string) => ({
      id,
      clientId: CLIENT,
      connectionId,
      kind,
      trigger: "manual",
      status: "succeeded",
      attempts: 1,
      progress: 100,
      stage: null,
      capabilityResults: {},
      stats: {},
      errorSummary: null,
      createdAt: at,
      runAfter: at,
      retryCapabilities: null,
      startedAt: at,
      finishedAt: at,
    });
    const history = {
      listSyncJobs: async () => ({
        rows: [run("j1", "a1", "full"), run("j2", "g1", "identity")],
        total: 2,
      }),
    } as unknown as Partial<EstateRepository>;
    const first = show("owner", history);
    await row();
    for (const service of ["Azure Infrastructure", "Microsoft Graph"])
      expect(
        screen.getByRole("button", { name: `Sync now: Contoso Production, ${service}` }),
      ).toBeVisible();
    first.unmount();
    query = "view=history";
    show("owner", history);
    const entry = async (name: string) => (await screen.findByText(name)).closest("tr");
    expect(await entry("Contoso Production (Azure)")).not.toBeNull();
    expect(await entry("Contoso Production (Microsoft Graph)")).not.toBeNull();
    expect(screen.queryByText("Contoso Production")).toBeNull();
  });

  it("without a job the history is a sentence, not an empty table", async () => {
    query = "view=history";
    show();
    expect(await screen.findByText(/^No syncs yet/)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("what is not confirmed", () => {
  it("a connection that never signed in is under no tenant and shows the entered ID as entered", async () => {
    data.graph = async () => [
      graph({
        status: "pending",
        lastSyncAt: null,
        lastSuccessfulSyncAt: null,
        lastValidatedAt: null,
        capabilities: {},
      }),
    ];
    show();
    const open = within(await screen.findByTestId("tenant-unconfirmed"));
    expect(open.getByText("Staff directory")).toBeVisible();
    expect(open.getByText(/Tenant ID entered:/)).toBeVisible();
    expect(open.getByRole("button", { name: `Copy tenant ID ${STAFF}` })).toBeVisible();
    expect(open.getByTestId("connection-status")).toHaveTextContent("Access not checked");
    const staff = await tenant(STAFF);
    expect(service(staff, "Microsoft Graph").getByTestId("service-state")).toHaveTextContent(
      "Not connected",
    );
  });

  const subscriptions = async () => {
    const card = within(await screen.findByTestId("azure-connection-a1"));
    fireEvent.click(card.getByRole("button", { name: /^Details/ }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.mouseDown(dialog.getByRole("tab", { name: /^Subscriptions/ }));
    return dialog;
  };

  it("a subscription of another tenant is said in the row, and explained in the details", async () => {
    data.subs = async () => [
      sub(),
      sub({ id: "s2", externalId: "e2", displayName: "Older one", tenantId: null }),
      sub({ id: "s3", externalId: "e3", displayName: "Moved one", tenantId: SHOPPERS }),
    ];
    show();
    expect(await screen.findByTestId("subscription-notice")).toHaveTextContent(
      "1 subscription belongs to another tenant now.",
    );
    // It is not moved under the other tenant by CloudLedger.
    expect((await tenant(SHOPPERS)).queryByRole("region", { name: /^Azure/ })).toBeNull();
    const details = await subscriptions();
    expect(await details.findByTestId("another-tenant")).toHaveTextContent(SHOPPERS);
    expect(details.getByTestId("tenant-not-confirmed")).toHaveTextContent(/for 1 subscription yet/);
  });

  it("one that waits for a choice is said, with the way to choose", async () => {
    data.subs = async () => [
      sub(),
      sub({ id: "n", externalId: "n", displayName: "Zeta", isSelected: false, choice: "waiting" }),
    ];
    show();
    const card = within(await screen.findByTestId("azure-connection-a1"));
    expect(await card.findByText(/1 new subscription found, not monitored/)).toBeVisible();
    expect(card.getByRole("button", { name: "Choose subscriptions" })).toBeVisible();
  });

  it("the resources of one connection open from its row, with its only subscription", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Resources of Production estate" }));
    expect(setClientId).toHaveBeenCalledWith(CLIENT);
    expect(setRefinement).toHaveBeenCalledWith({
      subscriptionId: "s1",
      projectId: null,
      environmentId: null,
    });
    expect(push).toHaveBeenCalledWith("/app/inventory");
  });

  it("the resources of a subscription open with exactly that scope", async () => {
    show();
    const details = await subscriptions();
    fireEvent.click(
      await details.findByRole("button", {
        name: "Resource groups and resources of Main subscription",
      }),
    );
    expect(setClientId).toHaveBeenCalledWith(CLIENT);
    expect(setRefinement).toHaveBeenCalledWith({
      subscriptionId: "s1",
      projectId: null,
      environmentId: null,
    });
    expect(push).toHaveBeenCalledWith("/app/inventory");
  });
});

it("what was read of a directory with one role is gone when the role changes (C-16)", async () => {
  const app = "00000000-0000-4000-8000-0000000000f1";
  data.graph = async () => [graph({ applicationId: app })];
  const asked = vi.fn(async () => [
    { connectionId: "g1", clientId: CLIENT, appId: app, lastSecretEndAt: at, credentials: [] },
  ]);
  const page = show("owner", { listCredentialAlerts: asked as never });
  const notice = /^Every secret of its application in Microsoft Entra ID has expired/;
  expect(await screen.findByText(notice)).toBeVisible();
  page.as("viewer");
  await tenant(STAFF);
  expect(screen.queryByText(notice)).toBeNull();
  expect(asked).toHaveBeenCalledTimes(1);
});

describe("the directory, after the administrator consent for Azure", () => {
  it("offers the directory of the same client, and can be left", async () => {
    query = "connected=1&then=a1";
    show();
    const part = within(await screen.findByRole("region", { name: "Next: Microsoft Entra ID" }));
    const link = part.getByRole("link", { name: "Connect Microsoft Entra ID" });
    expect(link.getAttribute("href")).toContain(`client=${CLIENT}`);
    fireEvent.click(part.getByRole("button", { name: "Not now" }));
    expect(replace.mock.calls[0]![0]).not.toContain("then=");
  });

  it.each(["", "then=directory", "then=somebody-elses"])("is not shown for %j", async (q) => {
    query = q;
    show();
    await tenant(STAFF);
    expect(screen.queryByRole("region", { name: /^Next:/ })).toBeNull();
  });

  it("is not shown to a viewer who opens the link", async () => {
    query = "then=a1";
    show("viewer");
    await tenant(STAFF);
    expect(screen.queryByRole("region", { name: /^Next:/ })).toBeNull();
  });
});
