import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionCenterPage } from "@/features/actions/action-center-page";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import type { DirectoryObject } from "@/lib/domain/directory";
import type { CapabilityStatus, Connection, GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * The Action Center on the synthetic data: an empty list says what it is based on (C-04), and an
 * unresolved expired credential stays in it (C-05).
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/actions",
  useSearchParams: () => new URLSearchParams(),
}));

let repo: EstateRepository;
let workspace: Workspace;
let azure: Connection;
let graph: GraphConnection;
const now = new Date().toISOString();
const read: CapabilityStatus = { status: "available", checkedAt: now, lastCompleteAt: now };
beforeAll(async () => {
  const data = generateDemoDataset(new Date());
  repo = new DemoRepository(data, memoryOverlayStore());
  const healthy = { status: "active", statusMessage: null, credentialExpiresAt: null } as const;
  azure = {
    ...(await repo.listConnections(null))[0]!,
    ...healthy,
    capabilities: Object.fromEntries(
      ["defender", "advisor", "monitor_alerts", "resource_health", "service_health"].map((k) => [
        k,
        read,
      ]),
    ),
  };
  graph = {
    ...(await repo.listGraphConnections(null))[0]!,
    ...healthy,
    capabilities: { directory_applications: read, directory_service_principals: read },
  };
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  workspace = {
    mode: "live",
    basePath: "/app",
    organization: { ...data.organization, isDemo: false },
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "owner",
    permissions: ROLE_PERMISSIONS.owner,
    clientAccess: "all",
    memberships: [],
  };
});
beforeEach(() => window.localStorage.clear());

type Overrides = Partial<Record<keyof EstateRepository, (...args: never[]) => unknown>>;
const none = () => Promise.resolve([]);
/** An organization in which nothing is open. */
const quiet = (): Overrides => ({
  listFindings: none,
  listRecommendations: none,
  listHealthEvents: none,
  listMonitorAlerts: none,
  listBudgets: none,
  listCredentialAlerts: none,
  getSyncStates: () => Promise.resolve({ connections: [], jobs: [] }),
  listConnections: () => Promise.resolve([azure]),
  listGraphConnections: () => Promise.resolve([graph]),
  expiredApplications: () => Promise.resolve({ rows: [], total: 0 }),
  directoryChecks: () => Promise.resolve(new Map()),
  listDirectoryChanges: () => Promise.resolve({ rows: [], total: 0 }),
});
function show(o: Overrides, role: Role = "owner") {
  const reads = { ...quiet(), ...o };
  const repository = new Proxy(repo, {
    get(target, key, receiver) {
      const replaced = reads[key as keyof EstateRepository];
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
        <ScopeProvider storageKey="test">
          <ActionCenterPage />
        </ScopeProvider>
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const app = (n: number, days: number): DirectoryObject => ({
  id: `row-${n}`,
  connectionId: graph.id,
  clientId: graph.clientId,
  tenantId: graph.externalTenantId!,
  type: "application",
  objectId: `object-${n}`,
  displayName: `Legacy app ${n}`,
  userPrincipalName: null,
  mail: null,
  appId: `app-${n}`,
  subType: null,
  origin: null,
  reads: {},
  highImpact: [],
  properties: { secretsReturned: true, certificatesReturned: true },
  firstSeenAt: now,
  lastSeenAt: now,
  notReturnedSince: null,
  credentials: [
    {
      kind: "secret",
      keyId: `key-${n}`,
      usage: null,
      displayName: null,
      startAt: null,
      endAt: new Date(Date.now() - days * 86_400_000).toISOString(),
      renewedByMicrosoft: false,
      notReturnedSince: null,
    },
  ],
});

describe("an empty Action Center", () => {
  it("everything was read: no open items", async () => {
    show({});
    expect(await screen.findByText("No open items")).toBeVisible();
    expect(screen.queryByTestId("actions-incomplete")).toBeNull();
  });

  it.each<[string, Partial<GraphConnection>["capabilities"]]>([
    ["never read", {}],
    [
      "refused",
      { directory_applications: { status: "missing_permission", checkedAt: now, message: "403" } },
    ],
  ])("applications %s: not 'no open items', and the source is named", async (_what, caps) => {
    show({ listGraphConnections: () => Promise.resolve([{ ...graph, capabilities: caps }]) });
    expect(await screen.findByText("No open items in the data read so far")).toBeVisible();
    expect(screen.queryByText("No open items")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Sources without a current complete read/ }),
    );
    const details = await screen.findByRole("dialog");
    expect(details).toHaveTextContent(`${graph.displayName} (Microsoft Graph) · app registrations`);
  });

  it("nothing connected: nothing is claimed", async () => {
    show({ listConnections: none, listGraphConnections: none });
    expect(await screen.findByText("No open items in the data read so far")).toBeVisible();
    expect(screen.getByText(/Azure is not connected here.*Microsoft Graph is not/)).toBeVisible();
  });

  it("a role without Identity asks for no names and is told what is missing", async () => {
    const asked = vi.fn(none);
    show({ listCredentialAlerts: asked, expiredApplications: asked }, "viewer");
    expect(await screen.findByText("No open items your role includes")).toBeVisible();
    expect(screen.getByText(/does not include .*application credentials/)).toBeVisible();
    expect(asked).not.toHaveBeenCalled();
  });

  it("expired credentials that cannot be loaded are unknown, and the rest of the list stays", async () => {
    show({ expiredApplications: () => Promise.reject(new Error("refused")) });
    expect(await screen.findByTestId("actions-incomplete")).toHaveTextContent(
      "expired credentials could not be loaded for app registrations of",
    );
    expect(screen.queryByText("No open items")).toBeNull();
  });
});

it("counts every newly granted permission, also beyond the first page", async () => {
  const at = new Date().toISOString();
  const grants = Array.from({ length: 501 }, (_, i) => ({
    id: `grant-${i}`,
    connectionId: graph.id,
    clientId: graph.clientId,
    objectType: "service_principal",
    objectId: `sp-${i}`,
    objectName: `App ${i}`,
    area: "granted_permission",
    action: "added",
    details: { permission: "Directory.ReadWrite.All" },
    detectedAt: at,
  }));
  show({
    listDirectoryChanges: ((q: { page: number; pageSize: number }) =>
      Promise.resolve({
        rows: grants.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
        total: grants.length,
      })) as never,
  });
  expect(await screen.findByText(/^501 high-impact permissions newly granted in/)).toBeVisible();
});

describe("credentials that expired long ago", () => {
  it("stay as one item, found by the name of each application", async () => {
    const apps = Array.from({ length: 12 }, (_, i) => app(i, 90 + i));
    const asked = vi.fn(() => Promise.resolve({ rows: apps, total: 12 }));
    show({ expiredApplications: asked });
    const link = await screen.findByRole("link", {
      name: "12 app registrations with credentials that expired more than 30 days ago",
    });
    expect(link).toHaveAttribute(
      "href",
      `/app/identity?tab=applications&connection=${graph.id}&filter=expired`,
    );
    const box = screen.getByRole("searchbox", { name: "Search items" });
    fireEvent.change(box, { target: { value: "legacy app 11" } });
    await waitFor(() => expect(screen.getByText("1 of 1 items")).toBeInTheDocument());
    fireEvent.change(box, { target: { value: "no such app" } });
    expect(await screen.findByText("No items match these filters")).toBeVisible();
    // One question for all lists of all directories.
    expect(asked).toHaveBeenCalledTimes(1);
  });
});

/** C-02: 196 and more affected resources ended the page with an error before. */
it("opens with 1,000 findings on different resources", async () => {
  const finding = (await repo.listFindings({ clientId: null })).find((f) => f.status === "open");
  const requests: number[] = [];
  show({
    listFindings: () =>
      Promise.resolve(
        Array.from({ length: 1_000 }, (_, i) => ({
          ...finding!,
          id: `f${i}`,
          resourceId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        })),
      ),
    listResources: (q: Parameters<EstateRepository["listResources"]>[0]) => {
      const length = (q.ids ?? []).join(",").length;
      requests.push(length);
      if (length > 7_000) return Promise.reject(new Error("414 URI Too Long"));
      return Promise.resolve({ rows: [], total: 0 });
    },
  });
  expect(await screen.findByText("1000 items")).toBeInTheDocument();
  expect(requests.length).toBeGreaterThan(5);
});
