import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphConnectionCard, GraphConnectionDetail } from "@/features/connections/graph-status";
import { ClientIdentityCard, graphStatusWord } from "@/features/identity/client-identity-card";
import { IdentityPage } from "@/features/identity/identity-page";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import { POSSIBLY_ANOTHER_API } from "@/lib/domain/directory";
import type { GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * Identity screens (plan 6.2) on the synthetic directories: every state has its own words, a
 * number exists only for a complete read, and a role without `identity.view` causes no request.
 */
const nav = vi.hoisted(() => ({ params: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/identity",
  useSearchParams: () => new URLSearchParams(nav.params),
}));

let repo: EstateRepository;
let workspace: Workspace;
let graph: GraphConnection[];
beforeAll(async () => {
  const data = generateDemoDataset(new Date());
  repo = new DemoRepository(data, memoryOverlayStore());
  graph = await repo.listGraphConnections(null);
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  workspace = {
    mode: "live",
    basePath: "/app",
    organization: { ...data.organization, isDemo: false },
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "owner",
    permissions: ROLE_PERMISSIONS.owner,
    memberships: [],
  };
});
beforeEach(() => {
  nav.params = "";
  window.localStorage.clear();
});

type Overrides = Partial<Record<keyof EstateRepository, (...args: never[]) => unknown>>;
function show(node: ReactNode, o: Overrides = {}, role: Role = "owner") {
  const repository = new Proxy(repo, {
    get(target, key, receiver) {
      const replaced = o[key as keyof EstateRepository];
      if (replaced) return replaced;
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as EstateRepository;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider
        workspace={{ ...workspace, role, permissions: ROLE_PERMISSIONS[role] }}
        repository={repository}
      >
        <ScopeProvider storageKey="test">{node}</ScopeProvider>
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const connections = (rows: GraphConnection[]) => ({
  listGraphConnections: () => Promise.resolve(rows),
});
const tenant = async (c: GraphConnection) => within(await screen.findByTestId(`tenant-${c.id}`));
/** The fully read tenant and the one whose groups are refused. */
const full = () => graph.find((c) => c.capabilities.directory_groups?.status === "available")!;
const refused = () => graph.find((c) => c.capabilities.directory_groups?.status !== "available")!;

describe("Identity overview", () => {
  it("shows each tenant by itself, with counts of complete reads and their dates", async () => {
    show(<IdentityPage />);
    const t = await tenant(full());
    for (const type of ["user", "group", "application", "service_principal"])
      await waitFor(() =>
        expect(
          within(t.getByTestId(`list-${type}`)).getByTitle(/^As of .* UTC$/),
        ).toHaveTextContent(/^[1-9]\d*$/),
      );
    expect(await tenant(refused())).toBeTruthy();
    expect(screen.getByText(/Microsoft Graph is not connected for .*Azure works/)).toBeVisible();
  });

  it("a refused list has no number and names the permission", async () => {
    show(<IdentityPage />);
    const row = (await tenant(refused())).getByTestId("list-group");
    expect(row).toHaveTextContent("Unavailable");
    expect(row).toHaveTextContent("Group.ReadBasic.All");
    expect(row).toHaveTextContent("None yet");
    expect(within(row).queryByText(/^\d+$/)).toBeNull();
  });

  it("connected but not read: words, and credentials are unknown", async () => {
    show(<IdentityPage />, connections([{ ...full(), capabilities: {}, lastSyncAt: null }]));
    const t = await tenant(full());
    expect(t.getAllByText("Not read yet").length).toBeGreaterThanOrEqual(4);
    expect(t.getByText(/^Unknown: .*no complete read/)).toBeInTheDocument();
    expect(t.queryByText(/^\d+$/)).toBeNull();
  });

  it("a failed read keeps the count with its date and says so", async () => {
    const c = full();
    const users = { ...c.capabilities.directory_users!, status: "error" as const };
    show(
      <IdentityPage />,
      connections([{ ...c, capabilities: { ...c.capabilities, directory_users: users } }]),
    );
    const row = (await tenant(c)).getByTestId("list-user");
    await waitFor(() => expect(within(row).getByTitle(/^As of/)).toBeInTheDocument());
    expect(row).toHaveTextContent(/The last read failed\. Showing data of/);
  });

  it("a disconnected tenant keeps its data with the date it is kept until", async () => {
    show(
      <IdentityPage />,
      connections([{ ...full(), status: "disabled", disconnectedAt: new Date().toISOString() }]),
    );
    const t = await tenant(full());
    expect(t.getByText(/^Disconnected on .*no longer updated/)).toBeInTheDocument();
  });

  it("not connected: explains it and offers to connect only to those who may", async () => {
    show(<IdentityPage />, connections([]));
    expect(await screen.findByText("Microsoft Graph is not connected")).toBeVisible();
    expect(screen.getByRole("link", { name: "Connect Microsoft Graph" })).toHaveAttribute(
      "href",
      "/app/connections/new",
    );
  });
  it("not connected, Security Analyst: no connect button", async () => {
    show(<IdentityPage />, connections([]), "security_analyst");
    expect(await screen.findByText("Microsoft Graph is not connected")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Connect Microsoft Graph" })).toBeNull();
  });

  it("a failed request is an error with a retry, never 'not connected'", async () => {
    show(<IdentityPage />, { listGraphConnections: () => Promise.reject(new Error("x")) });
    expect(await screen.findByRole("button", { name: /retry|try again/i })).toBeVisible();
    expect(screen.queryByText("Microsoft Graph is not connected")).toBeNull();
  });

  it.each(["finance", "viewer"] as const)("%s: an explanation and no request", async (role) => {
    const asked = vi.fn(() => Promise.resolve([]));
    show(
      <IdentityPage />,
      { directoryCounts: asked, listCredentialAlerts: asked, searchDirectory: asked },
      role,
    );
    expect(await screen.findByText("Your role does not include Identity")).toBeVisible();
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("Identity lists", () => {
  it("Users: names without a file to download", async () => {
    nav.params = `tab=users&connection=${full().id}`;
    show(<IdentityPage />);
    expect((await screen.findAllByRole("button", { name: /Keller/ })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /CSV/i })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search users" })).toBeInTheDocument();
  });

  it("Groups and applications can be exported", async () => {
    nav.params = `tab=groups&connection=${full().id}`;
    show(<IdentityPage />);
    expect(await screen.findByRole("button", { name: /CSV/i })).toBeInTheDocument();
  });

  describe("the file", () => {
    const files: { name: string; text: Promise<string> }[] = [];
    beforeEach(() => {
      files.length = 0;
      let blob: Blob | null = null;
      URL.createObjectURL = vi.fn((b: Blob) => ((blob = b), "blob:x"));
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        // jsdom has no Blob.text().
        const reader = new FileReader();
        const text = new Promise<string>((done) => {
          reader.onload = () => done(reader.result as string);
        });
        reader.readAsText(blob!);
        files.push({ name: this.download, text });
      });
    });
    const exported = async (o: Overrides) => {
      nav.params = `tab=groups&connection=${full().id}`;
      show(<IdentityPage />, o);
      const button = await screen.findByRole("button", { name: /CSV/i });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(files).toHaveLength(1));
      return { name: files[0]!.name, lines: (await files[0]!.text).trim().split(/\r?\n/) };
    };

    it("says when the list is complete, old or no longer updated", async () => {
      const now = await exported({});
      expect(now.lines[0]).toMatch(/Last complete read of the list,State of the list$/);
      expect(now.lines[1]).toMatch(/,Complete$/);
      const c = full();
      const groups = c.capabilities.directory_groups!;
      files.length = 0;
      cleanup();
      const failed = await exported(
        connections([
          {
            ...c,
            capabilities: {
              ...c.capabilities,
              directory_groups: { ...groups, status: "error", message: "HTTP 503" },
            },
          },
        ]),
      );
      expect(failed.lines[1]).toContain("The last read failed. Showing data of");
      files.length = 0;
      cleanup();
      const gone = await exported(
        connections([{ ...c, status: "disabled", disconnectedAt: new Date().toISOString() }]),
      );
      expect(gone.lines[1]).toContain("no longer updated");
    });

    it.each([
      ["tab=applications", "Reporting export"],
      ["tab=applications&view=enterprise", "ServicePrincipalId|Type"],
    ])("applications (%s) are exported with ids and credentials", async (query, expected) => {
      nav.params = `${query}&connection=${full().id}`;
      show(<IdentityPage />);
      const button = await screen.findByRole("button", { name: /CSV/i });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(files).toHaveLength(1));
      const text = await files[0]!.text;
      expect(text).toMatch(/^.?Name,Application \(client\) ID,Object ID,/);
      expect(text.split(/\r?\n/)[0]).toMatch(/,Credentials,Tenant ID,/);
      expect(text).toMatch(new RegExp(expected));
      expect(text).toMatch(/Client secret: 20\d\d-|Certificate: 20\d\d-|renewed by Microsoft/);
    });

    it("an export that ends early is a partial file", async () => {
      const list = (q: Parameters<EstateRepository["searchDirectory"]>[0]) =>
        repo.searchDirectory(q);
      const cut = await exported({
        searchDirectory: async (q: Parameters<EstateRepository["searchDirectory"]>[0]) =>
          (q.pageSize ?? 0) < 500
            ? list(q)
            : q.page === 1
              ? { ...(await list(q))!, total: 9_999 }
              : { rows: [], total: 9_999 },
      });
      expect(cut.name).toContain("partial");
    });
  });

  it("a refused list asks for nothing and explains itself", async () => {
    nav.params = `tab=groups&connection=${refused().id}`;
    const searchDirectory = vi.fn();
    show(<IdentityPage />, { searchDirectory });
    expect((await screen.findAllByText(/Group\.ReadBasic\.All/)).length).toBeGreaterThan(0);
    expect(searchDirectory).not.toHaveBeenCalled();
    expect(screen.queryByText("No groups")).toBeNull();
  });

  it("an empty complete read is empty as of its date", async () => {
    nav.params = `tab=groups&connection=${full().id}`;
    show(<IdentityPage />, { searchDirectory: () => Promise.resolve({ rows: [], total: 0 }) });
    expect(await screen.findByText(/^Microsoft returned no groups on /)).toBeVisible();
  });

  it("details open from the name and end with both ids of an application", async () => {
    nav.params = `tab=applications&connection=${full().id}`;
    show(<IdentityPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Reporting export/ }))[0]!);
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getAllByText("Application (client) ID").length).toBeGreaterThan(0);
    expect(sheet.getByText("Object ID")).toBeInTheDocument();
  });

  it("a connection id of another workspace falls back to an own one", async () => {
    nav.params = "tab=users&connection=00000000-0000-4000-8000-00000000ffff";
    show(<IdentityPage />);
    expect(await screen.findByRole("combobox", { name: "Tenant" })).toBeInTheDocument();
  });
});

describe("Clients and connections", () => {
  it("one word per state", () => {
    const c = full();
    expect(graphStatusWord([])).toBe("not connected");
    expect(graphStatusWord([c])).toBe("connected");
    expect(graphStatusWord([{ ...c, lastSuccessfulSyncAt: null }])).toBe("not read yet");
    expect(graphStatusWord([{ ...c, status: "error" }])).toBe("needs attention");
    expect(graphStatusWord([{ ...c, status: "disabled" }])).toBe("disconnected");
  });

  it("client page: counts for a role with Identity", async () => {
    show(<ClientIdentityCard clientId={full().clientId} />);
    const card = within(await screen.findByTestId("client-identity"));
    expect(await card.findByRole("button", { name: "Open Identity" })).toBeInTheDocument();
    expect(await card.findByText(/applications? with a credential that ends/)).toBeInTheDocument();
  });

  it("client page: a Viewer sees the state but no names, counts or requests", async () => {
    const asked = vi.fn(() => Promise.resolve([]));
    show(
      <ClientIdentityCard clientId={full().clientId} />,
      { directoryCounts: asked, listCredentialAlerts: asked },
      "viewer",
    );
    const card = within(await screen.findByTestId("client-identity"));
    expect(await card.findByText(/Your role does not include users, groups/)).toBeInTheDocument();
    expect(card.queryByRole("button", { name: "Open Identity" })).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it("client page: 0 applications only for lists that were read", async () => {
    const c = full();
    const { directory_service_principals: _unread, ...rest } = c.capabilities;
    show(<ClientIdentityCard clientId={c.clientId} />, {
      ...connections([{ ...c, capabilities: rest }]),
      listCredentialAlerts: () => Promise.resolve([]),
    });
    expect(
      await screen.findByText(/^0 applications .*in the lists that were read completely\.$/),
    ).toBeInTheDocument();
  });

  const state = { connectionId: "x", active: [], lastFinished: null, capabilities: {} };
  it("the card belongs to Microsoft Graph and does not speak about Azure's state", () => {
    show(
      <GraphConnectionCard
        connection={refused()}
        client="Client"
        state={state}
        statesLoaded
        syncing={false}
        onSync={vi.fn()}
        onOpen={vi.fn()}
      />,
      {},
      "viewer",
    );
    const card = within(screen.getByTestId(`graph-connection-${refused().id}`));
    expect(card.getByText(/Microsoft Graph · Optional/)).toBeInTheDocument();
    expect(card.getByText("3 of 4 read completely")).toBeInTheDocument();
    expect(card.queryByRole("link", { name: "Open Identity" })).toBeNull();
    expect(card.queryByRole("button", { name: /Sync now/ })).toBeNull();
  });

  it.each([
    [null, "Not checked yet."],
    [
      { result: "not_checked", checkedAt: "2026-12-24T10:00:00Z" },
      /Whether it can change anything is unknown/,
    ],
    [
      { result: "unclear", checkedAt: "2026-12-24T10:00:00Z", unclear: ["Sites.Selected"] },
      /Not certain that these only read: Sites\.Selected/,
    ],
    [
      { result: "read_only", checkedAt: "2026-12-24T10:00:00Z", extraRead: ["AuditLog.Read.All"] },
      /Read permissions CloudLedger does not use: AuditLog\.Read\.All/,
    ],
    [
      { result: "write", checkedAt: "2026-12-24T10:00:00Z", write: ["Mail.Send"] },
      /application has permissions that allow changes or actions: Mail\.Send/,
    ],
    [
      {
        result: "write",
        checkedAt: "2026-12-24T10:00:00Z",
        write: [`Mail.Send ${POSSIBLY_ANOTHER_API}`],
      },
      /application may have permissions that allow changes or actions: Mail\.Send \(possibly of another API/,
    ],
  ])("details say what the permission check established: %j", (check, text) => {
    const permissionCheck = check && {
      write: [],
      unclear: [],
      extraRead: [],
      missing: [],
      ...check,
    };
    show(
      <GraphConnectionDetailOpen
        connection={{ ...full(), permissionCheck } as GraphConnection}
        state={state}
      />,
    );
    expect(screen.getByText(text)).toBeInTheDocument();
    if (check) expect(screen.getByText(/ownership given to the application/)).toBeInTheDocument();
    else expect(screen.queryByText(/only read permissions/i)).toBeNull();
  });
});

/** The detail view uses the title parts of a sheet, which need a dialog around them. */
function GraphConnectionDetailOpen(p: {
  connection: GraphConnection;
  state: Parameters<typeof GraphConnectionDetail>[0]["state"];
}) {
  return (
    <Sheet open>
      <SheetContent>
        <GraphConnectionDetail
          {...p}
          partner={null}
          separate={false}
          manageable={false}
          onRemoved={() => {}}
        />
      </SheetContent>
    </Sheet>
  );
}
