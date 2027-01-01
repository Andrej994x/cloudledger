import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import type { Client, Connection, GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";
import { client, connection } from "../factories";

/**
 * A client without a connection (owner request 2026-12-26, section 9): one action, no empty
 * numbers or tables, a short form, and the client is kept on the way to its first connection.
 */
const push = vi.fn();
const setClientId = vi.fn();
const setRefinement = vi.fn();
let params: Record<string, string> = {};
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/app/clients",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => params,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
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
const { ClientsPage } = await import("@/features/clients/clients-page");
const { ClientDetailPage } = await import("@/features/clients/client-detail-page");
const { DashboardPage } = await import("@/features/dashboard/dashboard-page");

const ID = "00000000-0000-4000-8000-0000000000c1";
const PATH = `/app/connections/new?client=${ID}`;
let clients: Client[];
let azure: () => Promise<Connection[]>;
let graph: () => Promise<GraphConnection[]>;
const saveClient = vi.fn(async (v: object) => client({ ...v, id: ID }));

function show(page: ReactNode, role: Role = "owner") {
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
  const known: Partial<Record<keyof EstateRepository, unknown>> = {
    listClients: async () => clients,
    listConnections: () => azure(),
    listGraphConnections: () => graph(),
    getSyncStates: async () => ({ connections: [] }),
    saveClient,
    listChanges: async () => ({ rows: [], total: 0 }),
  };
  // Every other list is empty, as it is for a new client.
  const repository = new Proxy(known, {
    get: (t, k) => t[k as keyof EstateRepository] ?? (async () => []),
  }) as unknown as EstateRepository;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repository}>
        {page}
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  params = { id: ID };
  clients = [client({ id: ID, name: "Contoso Ltd" })];
  azure = async () => [];
  graph = async () => [];
});

it("a number of the client opens the whole client, not a subscription chosen before", async () => {
  azure = async () => [connection({ clientId: ID })];
  show(<ClientDetailPage />);
  fireEvent.click(await screen.findByRole("link", { name: /Resources/ }));
  expect(setClientId).toHaveBeenCalledWith(ID);
  expect(setRefinement).toHaveBeenCalledWith({
    subscriptionId: null,
    projectId: null,
    environmentId: null,
  });
});

it("the dashboard names the service of connections with one name (D2)", async () => {
  const both = { clientId: ID, displayName: "Contoso Production", status: "active" } as const;
  azure = async () => [connection({ ...both, id: "a" })];
  graph = async () => [
    {
      ...connection({ ...both, id: "g" }),
      provider: "microsoft_graph",
    } as unknown as GraphConnection,
  ];
  show(<DashboardPage />);
  await waitFor(() => {
    expect(screen.getByText("Contoso Production (Azure)")).toBeVisible();
    expect(screen.getByText("Contoso Production (Microsoft Graph)")).toBeVisible();
  });
  expect(screen.queryByText("Contoso Production")).toBeNull();
});

describe("nothing connected", () => {
  it.each([
    ["the client", <ClientDetailPage key="c" />, "Nothing connected for Contoso Ltd", PATH],
    ["the dashboard", <DashboardPage key="d" />, "No connections yet", "/app/connections/new"],
  ])("%s shows one action and no empty numbers, charts or tables", async (_n, page, title, to) => {
    show(page);
    expect(await screen.findByText(title)).toBeVisible();
    const add = screen.getAllByRole("link", { name: /Add connection/ });
    expect(add).toHaveLength(1);
    expect(add[0]).toHaveAttribute("href", to);
    expect(screen.queryByText(/Spend/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("the card of the client says it once and leads to its connection", async () => {
    show(<ClientsPage />);
    expect(await screen.findByText("Nothing connected")).toBeVisible();
    expect(screen.getByRole("link", { name: "Add connection for Contoso Ltd" })).toHaveAttribute(
      "href",
      PATH,
    );
    expect(document.body.textContent).not.toMatch(/Spend|resources|not connected/);
  });

  it("a viewer is told who can connect and gets no action", async () => {
    show(<ClientDetailPage />, "viewer");
    expect(await screen.findByText(/An owner or administrator can connect/)).toBeVisible();
    expect(screen.queryByRole("link", { name: /Add connection/ })).toBeNull();
  });

  it("a list that could not be loaded is not called empty", async () => {
    const asked = vi.fn(() => Promise.reject(new Error("offline")));
    azure = asked;
    show(<ClientDetailPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "Contoso Ltd" })).toBeVisible();
    await waitFor(() => expect(screen.getAllByRole("tab").length).toBeGreaterThan(0));
    // The page stays as it is; the failed list is not asked for without end.
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
    expect(asked.mock.calls.length).toBeLessThan(5);
    expect(screen.queryByText(/Nothing connected/)).toBeNull();
  });
});

describe("with a connection", () => {
  it("the client page has the direct action next to the data", async () => {
    azure = async () => [
      connection({ id: "a1", clientId: ID, displayName: "Production", status: "pending" }),
    ];
    show(<ClientDetailPage />);
    expect(await screen.findByRole("link", { name: /Add connection/ })).toHaveAttribute(
      "href",
      PATH,
    );
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /^Connections/ }), { button: 0 });
    // The missing service is offered with the client and the service decided.
    expect(await screen.findByRole("link", { name: "Connect Microsoft Graph" })).toHaveAttribute(
      "href",
      `${PATH}&see=directory&direct=1`,
    );
  });
});

describe("a new client", () => {
  const open = async () => {
    show(<ClientsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /New client/ }));
    return within(await screen.findByRole("dialog"));
  };

  it("asks for a name first; the optional parts are closed", async () => {
    const dialog = await open();
    expect(dialog.getByLabelText("Name")).toBeVisible();
    for (const part of ["Contact", "Description, labels and notes"])
      expect(dialog.getByText(part).closest("details")).not.toHaveAttribute("open");
  });

  it("goes on with the connection of exactly the new client", async () => {
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Fabrikam" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create & connect" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(PATH));
    expect(saveClient).toHaveBeenCalledOnce();
    expect(saveClient.mock.calls[0]![0]).toMatchObject({ name: "Fabrikam" });
  });

  it("can be created without connecting", async () => {
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Fabrikam" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create client" }));
    await waitFor(() => expect(saveClient).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(push).not.toHaveBeenCalled();
  });

  it("a wrong value in the closed part opens it", async () => {
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Fabrikam" } });
    fireEvent.change(dialog.getByLabelText("Contact email"), { target: { value: "nobody" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create client" }));
    await waitFor(() =>
      expect(dialog.getByText("Contact").closest("details")).toHaveAttribute("open"),
    );
    // Only the part with the wrong value opens.
    expect(
      dialog.getByText("Description, labels and notes").closest("details"),
    ).not.toHaveAttribute("open");
    expect(dialog.getByLabelText("Contact email")).toBeInvalid();
    expect(saveClient).not.toHaveBeenCalled();
  });
});
