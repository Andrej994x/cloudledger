import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import type { Connection, GraphConnection, Subscription } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";
import { client, connection } from "../factories";

/**
 * Connections as Client → Tenant → Azure and Microsoft Graph (owner request 2026-12-26). The
 * main case is one client with two directories and a subscription that pays for the second one.
 */
const setClientId = vi.fn();
const setRefinement = vi.fn();
const push = vi.fn();
const replace = vi.fn();
let query = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => "/app/connections",
  useSearchParams: () => new URLSearchParams(query),
}));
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

function show(role: Role = "owner") {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo: false, settings: { stale_after_hours: 48 } },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role,
    permissions: ROLE_PERMISSIONS[role],
    memberships: [],
  } as unknown as Workspace;
  const repository = {
    listClients: async () => [client({ id: CLIENT, name: "Contoso Ltd" })],
    listConnections: () => data.azure(),
    listGraphConnections: () => data.graph(),
    listSubscriptions: () => data.subs(),
    getSyncStates: async () => ({ connections: data.jobs }),
    listSyncJobs: async () => [],
    listResources,
    directoryCounts: async () => new Map([["g1", counts]]),
  } as unknown as EstateRepository;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repository}>
        <ConnectionsPage />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const tenant = async (id: string) => within(await screen.findByTestId(`tenant-${id}`));
const service = (t: ReturnType<typeof within>, name: string) =>
  within(t.getByRole("region", { name: new RegExp(`^${name} of `) }));

beforeEach(() => {
  vi.clearAllMocks();
  query = "";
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
    expect(service(staff, "Azure infrastructure").getByText("Production estate")).toBeVisible();
    expect(
      await service(staff, "Azure infrastructure").findByText("Main subscription"),
    ).toBeVisible();
    expect(service(staff, "Microsoft Graph").getByText("Staff directory")).toBeVisible();

    const shoppers = await tenant(SHOPPERS);
    expect(shoppers.getByRole("heading", { level: 3 })).toHaveTextContent("shoppers.example");
    expect(shoppers.getByText("Detected, not connected")).toBeVisible();
    // The subscription that pays for it is not one of its own.
    expect(
      service(shoppers, "Azure infrastructure").getByTestId("service-state"),
    ).toHaveTextContent("Not configured");
    expect(shoppers.queryByText("Main subscription")).toBeNull();
    expect(shoppers.queryByRole("link", { name: "Connect Azure" })).toBeNull();
    expect(shoppers.getByTestId("billing-link")).toHaveTextContent(/gives no access to this one/);
    const directory = service(shoppers, "Microsoft Graph");
    expect(directory.getByTestId("service-state")).toHaveTextContent(
      "Detected, authorization required",
    );
    expect(directory.getByText(/Nothing was read from this directory/)).toBeVisible();
    expect(
      directory.getByRole("link", { name: "Connect Microsoft Graph for shoppers.example" }),
    ).toHaveAttribute("href", expect.stringContaining(SHOPPERS));
    expect(screen.getByTestId("discovery-note")).toHaveTextContent(/This list can be incomplete/);
  });

  it("numbers only from complete reads; a refused list is no access, not 0", async () => {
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
    expect(await card.findByText("52")).toBeVisible();
    // Zero is said because the list was read completely.
    expect(card.getByText("0")).toBeVisible();
    expect(card.getByText("No access")).toBeVisible();
    expect(card.getByText("Not read yet")).toBeVisible();
    expect(card.queryByText("7")).toBeNull();
    expect(card.queryByText("31")).toBeNull();
    expect(card.getByTestId("fact-permissions")).toHaveTextContent(/^PermissionsPartial/);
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
    expect(await a.findByText(/^Failed,/)).toBeVisible();
    expect(a.getByTestId("fact-sign-in")).toHaveTextContent("Accepted");
    expect(g.getByTestId("fact-last synchronization")).toHaveTextContent(/Succeeded/);
  });

  it("a list that could not be loaded is unknown, not absent; the other one stays", async () => {
    data.azure = fails;
    show();
    const staff = await tenant(STAFF);
    expect(service(staff, "Azure infrastructure").getByTestId("service-state")).toHaveTextContent(
      "Unknown",
    );
    expect(service(staff, "Microsoft Graph").getByText("Staff directory")).toBeVisible();
    expect(screen.getByRole("region", { name: "Azure connections" })).toBeVisible();
    expect(document.body).not.toHaveTextContent("No Azure connection of this client");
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
    expect(await screen.findByText("No connection yet")).toBeVisible();
    expect(screen.queryByTestId("discovery-note")).toBeNull();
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
    expect(open.getByText(/Tenant ID entered:/)).toHaveTextContent(STAFF);
    expect(open.getByTestId("fact-sign-in")).toHaveTextContent("Not checked yet");
    const staff = await tenant(STAFF);
    expect(service(staff, "Microsoft Graph").getByTestId("service-state")).toHaveTextContent(
      "Not configured",
    );
  });

  it("a subscription without Azure's tenant is apart, and one of another tenant says so", async () => {
    data.subs = async () => [
      sub(),
      sub({ id: "s2", externalId: "e2", displayName: "Older one", tenantId: null }),
      sub({ id: "s3", externalId: "e3", displayName: "Moved one", tenantId: SHOPPERS }),
    ];
    show();
    const open = within(await screen.findByTestId("tenant-not-confirmed"));
    expect(open.getAllByTestId("subscription")).toHaveLength(2);
    expect(open.queryByText("Main subscription")).toBeNull();
    expect(open.getByText(/Azure now names another tenant/)).toHaveTextContent(SHOPPERS);
    // It is not moved under the other tenant by CloudLedger.
    expect((await tenant(SHOPPERS)).queryByText("Moved one")).toBeNull();
  });

  it("several subscriptions: those that wait come first, the rest on request", async () => {
    data.subs = async () => [
      ...Array.from({ length: 7 }, (_, n) =>
        sub({ id: `s${n}`, externalId: `e${n}`, displayName: `Sub ${n}` }),
      ),
      sub({
        id: "n",
        externalId: "n",
        displayName: "Zeta new",
        isSelected: false,
        choice: "waiting",
      }),
    ];
    show();
    const card = within(await screen.findByTestId("azure-connection-a1"));
    expect(await card.findByText(/1 new subscription found and not monitored/)).toBeVisible();
    const rows = card.getAllByTestId("subscription");
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent("Zeta new");
    fireEvent.click(card.getByRole("button", { name: "Show all 8 subscriptions" }));
    expect(card.getAllByTestId("subscription")).toHaveLength(8);
  });

  it("the resources of a subscription open with exactly that scope", async () => {
    show();
    fireEvent.click(
      await screen.findByRole("button", {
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

describe("part 2 of both, after the administrator consent for Azure", () => {
  it("offers the directory of the same client, and can be left", async () => {
    query = "connected=1&then=a1";
    show();
    const part = within(await screen.findByRole("region", { name: "Part 2 of 2: the directory" }));
    const link = part.getByRole("link", { name: "Continue with the directory" });
    expect(link.getAttribute("href")).toContain(`client=${CLIENT}`);
    fireEvent.click(part.getByRole("button", { name: "Not now" }));
    expect(replace.mock.calls[0]![0]).not.toContain("then=");
  });

  it.each(["", "then=directory", "then=somebody-elses"])("is not shown for %j", async (q) => {
    query = q;
    show();
    await tenant(STAFF);
    expect(screen.queryByRole("region", { name: /^Part 2 of 2/ })).toBeNull();
  });

  it("is not shown to a viewer who opens the link", async () => {
    query = "then=a1";
    show("viewer");
    await tenant(STAFF);
    expect(screen.queryByRole("region", { name: /^Part 2 of 2/ })).toBeNull();
  });
});
