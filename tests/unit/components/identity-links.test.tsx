import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/layout/command-palette";
import { NotificationsPage } from "@/features/notifications/notifications-page";
import { ResourceDetailPage } from "@/features/inventory/resource-detail-page";
import { AccessRbac } from "@/features/security/access-rbac";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import { objectHref } from "@/lib/domain/directory-findings";
import type { GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/** Ways to an application from elsewhere: search, a resource, a role assignment, a notification. */
const nav = vi.hoisted(() => ({ id: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => "/app/page",
  useParams: () => ({ id: nav.id }),
  useSearchParams: () => new URLSearchParams(),
}));

let repo: EstateRepository;
let workspace: Workspace;
let directory: GraphConnection;
beforeAll(async () => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  const data = generateDemoDataset(new Date());
  repo = new DemoRepository(data, memoryOverlayStore());
  directory = (await repo.listGraphConnections(null)).find(
    (c) => c.displayName === "Northstar Entra ID",
  )!;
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
beforeEach(() => {
  nav.push.mockClear();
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
const refused = () => vi.fn(() => Promise.reject(new Error("refused")));

describe("search from every page (F-09)", () => {
  const search = async (text: string) => {
    fireEvent.click(screen.getByRole("button", { name: /search/i }));
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: text } });
  };

  it("finds an app registration by name, says its type and directory, and opens it", async () => {
    show(<CommandPalette />);
    await search("reporting exp");
    const group = await screen.findByText("Applications in Microsoft Entra ID");
    const options = within(group.parentElement!).getAllByRole("option");
    expect(options).toHaveLength(2);
    const registration = options.find((x) => x.textContent!.includes("App registration"))!;
    expect(registration).toHaveTextContent("Northstar Entra ID");
    const [app] = await repo.searchApplications("Reporting export", 8);
    fireEvent.click(registration);
    expect(nav.push).toHaveBeenCalledWith(`/app${objectHref({ ...app!, type: "application" })}`);
  });

  it("finds an application by its application ID", async () => {
    const [app] = await repo.searchApplications("Reporting export", 8);
    show(<CommandPalette />);
    await search(app!.appId!);
    expect(await screen.findAllByText("Reporting export")).toHaveLength(2);
  });

  it.each(["viewer", "finance"] as const)("%s: applications are not asked for", async (role) => {
    const asked = refused();
    const resources = vi.fn(() => Promise.resolve({ rows: [], total: 0 }));
    show(<CommandPalette />, { searchApplications: asked, listResources: resources }, role);
    await search("reporting");
    await waitFor(() => expect(resources).toHaveBeenCalled());
    expect(asked).not.toHaveBeenCalled();
    expect(screen.queryByText("Applications in Microsoft Entra ID")).toBeNull();
  });
});

describe("the managed identity of a resource (F-08)", () => {
  const resource = async () => {
    const found = await repo.listResources({ search: "id-portal-api", page: 1, pageSize: 5 });
    return found.rows.find((r) => r.name === "id-portal-api")!;
  };

  it("leads to the enterprise application Microsoft names for it", async () => {
    nav.id = (await resource()).id;
    show(<ResourceDetailPage />);
    const label = await screen.findByText("Managed identity");
    const link = within(label.parentElement!).getByRole("link", { name: "id-portal-api" });
    expect(link.getAttribute("href")).toMatch(/view=enterprise.*object=/);
  });

  it("is not asked for without identity.view", async () => {
    nav.id = (await resource()).id;
    const asked = refused();
    show(<ResourceDetailPage />, { azureIdentities: asked }, "viewer");
    await screen.findAllByRole("heading");
    expect(asked).not.toHaveBeenCalled();
    expect(screen.queryByText("Managed identity")).toBeNull();
  });
});

describe("principals of Azure roles (F-04)", () => {
  it("a name leads to its object, and the reason for a missing name can be chosen", async () => {
    show(<AccessRbac clientId={directory.clientId} />);
    const [name] = await screen.findAllByTestId("principal-name");
    expect(within(name!).getByRole("link").getAttribute("href")).toMatch(
      new RegExp(`^/app/identity\\?.*connection=${directory.id}.*object=`),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Name/ }));
    expect(await screen.findByText("With a name")).toBeVisible();
    // No wording calls a principal deleted as a fact.
    expect(document.body.textContent).not.toMatch(/was deleted|has been deleted/);
  });

  it("without identity.view there is no such filter", async () => {
    show(<AccessRbac clientId={directory.clientId} />, {}, "viewer");
    await screen.findAllByRole("row");
    expect(screen.queryByRole("button", { name: /^Name/ })).toBeNull();
  });
});

describe("notifications", () => {
  it("a notice about one application opens that application (C-17)", async () => {
    show(<NotificationsPage />);
    const link = await screen.findByRole("link", { name: /Reporting export: no owner any more/ });
    const params = new URLSearchParams(link.getAttribute("href")!.split("?")[1]);
    const row = await repo.getDirectoryObject(
      params.get("connection")!,
      "application",
      params.get("object")!,
    );
    expect(row?.displayName).toBe("Reporting export");
  });

  it("only settings of what the role can receive are offered, and saved", async () => {
    const save = vi.fn(() => Promise.resolve());
    show(<NotificationsPage />, { saveNotificationPreferences: save }, "viewer");
    const switches = await screen.findAllByRole("switch", { name: /in app$/ });
    expect(screen.queryByRole("switch", { name: /Entra application/ })).toBeNull();
    fireEvent.click(switches[0]!);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const saved = (save.mock.calls[0] as unknown as [{ category: string }[]])[0];
    expect(saved.map((p) => p.category)).not.toContain("identity_alert");
    expect(saved.map((p) => p.category)).not.toContain("app_credential_expiry");
  });
});
