import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { AccessRbac } from "@/features/security/access-rbac";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import type { GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/** Names in Azure RBAC (plan 5.4): only for a certain match, else the id and the reason. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/security",
  useSearchParams: () => new URLSearchParams(),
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
    mode: "demo",
    basePath: "/demo",
    organization: data.organization,
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "owner",
    permissions: ROLE_PERMISSIONS.owner,
    clientAccess: "all",
    memberships: [],
  };
});

type Overrides = Partial<Record<keyof EstateRepository, (...args: never[]) => unknown>>;
function show(clientId: string | null, o: Overrides = {}, role: Role = "owner") {
  const repository = new Proxy(repo, {
    get(target, key, receiver) {
      const replaced = o[key as keyof EstateRepository];
      if (replaced) return replaced;
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as EstateRepository;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider
        workspace={{ ...workspace, role, permissions: ROLE_PERMISSIONS[role] }}
        repository={repository}
      >
        <ScopeProvider storageKey="t">
          <AccessRbac clientId={clientId} />
        </ScopeProvider>
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
/** The client whose directory is fully read. */
const full = () => graph.find((c) => c.capabilities.directory_groups?.status === "available")!;

describe("directory names in Azure role assignments", () => {
  it("shows the name beside the id, which always stays", async () => {
    show(full().clientId);
    const names = await screen.findAllByTestId("principal-name");
    expect(names.length).toBeGreaterThan(0);
    expect(names.some((n) => n.textContent!.includes("Mara Keller"))).toBe(true);
    const cell = names[0]!.closest("td")!;
    // Short in the row; the button copies the whole id and names it for a screen reader.
    expect(cell.textContent).toMatch(/[0-9a-f]{8}…[0-9a-f]{4}/);
    expect(
      within(cell).getByRole("button", {
        name: /^Copy principal ID [0-9a-f]{8}(-[0-9a-f]{4}){3}-/,
      }),
    ).toBeInTheDocument();
  });

  it("not connected: every principal keeps its id with the reason", async () => {
    show(full().clientId, { listGraphConnections: () => Promise.resolve([]) });
    expect((await screen.findAllByText("Microsoft Graph is not connected")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByTestId("principal-name")).toBeNull();
  });

  it("a row without an ID keeps the shared reason from being said for all", async () => {
    const users = (withoutId: boolean): Overrides => ({
      listGraphConnections: () => Promise.resolve([]),
      listProviderRecords: async (q: Parameters<EstateRepository["listProviderRecords"]>[0]) => {
        const user = (await repo.listProviderRecords(q)).find((r) => r.state === "User")!;
        return ["one", "two", "three"].map((id, i) =>
          withoutId && i === 0
            ? { ...user, id, data: { ...user.data, principalId: null } }
            : { ...user, id },
        );
      },
    });
    show(full().clientId, users(false));
    const shared = await screen.findByTestId("principal-ids-only");
    const reason = /by ID\. (.+)\.$/.exec(shared.textContent!)![1]!;
    expect(screen.queryByText(reason)).toBeNull();
    cleanup();
    show(full().clientId, users(true));
    expect(await screen.findAllByText(reason)).toHaveLength(2);
    expect(screen.getByText("ID not reported")).toBeInTheDocument();
    expect(screen.queryByTestId("principal-ids-only")).toBeNull();
  });

  it("another tenant's directory never names a principal, even with the same ids", async () => {
    show(full().clientId, {
      listGraphConnections: () =>
        Promise.resolve([{ ...full(), externalTenantId: "00000000-0000-4000-8000-00000000dead" }]),
    });
    expect(
      (await screen.findAllByText("Microsoft Graph is not connected for this tenant")).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByTestId("principal-name")).toBeNull();
  });

  it("a refused list gives its reason only for that principal type", async () => {
    const c = full();
    show(c.clientId, {
      listGraphConnections: () =>
        Promise.resolve([
          {
            ...c,
            capabilities: {
              ...c.capabilities,
              directory_users: {
                status: "missing_permission",
                checkedAt: new Date().toISOString(),
              },
            },
          },
        ]),
      directoryNames: () => Promise.resolve([]),
    });
    expect((await screen.findAllByText("No permission to read users")).length).toBeGreaterThan(0);
  });

  it("a foreign group keeps its id and says why, without a claim about the group", async () => {
    const id = "00000000-0000-4000-8000-0000000000f9";
    show(full().clientId, {
      listProviderRecords: (async (
        ...args: Parameters<EstateRepository["listProviderRecords"]>
      ) => {
        const rows = await repo.listProviderRecords(...args);
        const first = rows.find((r) => r.source === "role_assignment");
        if (!first) return rows;
        const foreign = {
          ...first,
          id: "foreign",
          state: "ForeignGroup",
          data: { ...first.data, principalId: id },
        };
        return [foreign, ...rows];
      }) as never,
    });
    await screen.findAllByTestId("principal-name");
    const cell = screen.getByRole("button", { name: `Copy principal ID ${id}` }).closest("td")!;
    expect(within(cell).getByText("Foreign group")).toBeInTheDocument();
    expect(cell).toHaveTextContent(
      "Name not available: Microsoft lists the type as ForeignGroup, and CloudLedger reads names only for users, groups and service principals",
    );
    expect(cell).not.toHaveTextContent(/tenant|external|partner|deleted/i);
  });

  it("the reason of all of them is one sentence with one full stop (D3)", async () => {
    show(full().clientId, {
      listProviderRecords: (async (...args: Parameters<EstateRepository["listProviderRecords"]>) =>
        (await repo.listProviderRecords(...args)).map((r) =>
          r.source === "role_assignment" ? { ...r, state: "ForeignGroup" } : r,
        )) as never,
    });
    const said = await screen.findByTestId("principal-ids-only");
    expect(said.textContent).toBe(
      "Principals without a name are shown by ID. Name not available: Microsoft lists the type as ForeignGroup, and CloudLedger reads names only for users, groups and service principals.",
    );
  });

  it("a failed lookup leaves the ids and says so", async () => {
    show(full().clientId, { directoryNames: () => Promise.reject(new Error("x")) });
    // The reason of all of them is said once above the table, not in every row.
    expect(await screen.findByText(/Names could not be loaded/)).toHaveAttribute(
      "data-testid",
      "principal-ids-only",
    );
  });

  it("without identity.view no name is requested and the page says why", async () => {
    const directoryNames = vi.fn();
    // Finance has no security view; a Viewer sees role assignments but not the directory.
    show(full().clientId, { directoryNames }, "viewer");
    expect(
      await screen.findByText(/Your role does not include names from Microsoft Entra ID/),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("row").length).toBeGreaterThan(1));
    expect(directoryNames).not.toHaveBeenCalled();
    expect(screen.queryByTestId("principal-name")).toBeNull();
  });

  it("all clients together: each principal is looked up in its own client", async () => {
    const asked: string[] = [];
    show(null, {
      directoryNames: ((client: string, ids: string[]) => {
        asked.push(client);
        return repo.directoryNames(client, ids);
      }) as never,
    });
    await screen.findAllByTestId("principal-name");
    expect(new Set(asked)).toEqual(new Set(graph.map((c) => c.clientId)));
    expect(within(document.body).queryByText("NaN")).toBeNull();
  });
});
