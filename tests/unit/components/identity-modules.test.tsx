import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangesPage } from "@/features/changes/changes-page";
import { GovernancePage } from "@/features/governance/governance-page";
import { RecommendationsPage } from "@/features/recommendations/recommendations-page";
import { SecurityPage } from "@/features/security/security-page";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import { DIRECTORY_CHECKS, type DirectoryChecks } from "@/lib/domain/directory-findings";
import type { GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * Identity data in the other modules: each fact once, with the way to its application, and
 * nothing (no tab, no request) for a role without `identity.view` (C-16).
 */
const nav = vi.hoisted(() => ({ params: "", replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  usePathname: () => "/app/page",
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
    clientAccess: "all",
    memberships: [],
  };
});
beforeEach(() => {
  nav.params = "";
  nav.replace.mockClear();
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
const northstar = () => graph.find((c) => c.displayName === "Northstar Entra ID")!;
const own = async () => (await repo.directoryChecks(null)).get(northstar().id)!;
const only = (over: Partial<DirectoryChecks>): Overrides => ({
  listGraphConnections: () => Promise.resolve([northstar()]),
  directoryChecks: async () => new Map([[northstar().id, { ...(await own()), ...over }]]),
});

describe.each([
  ["Security", SecurityPage, "Identity checks"],
  ["Changes", ChangesPage, "Microsoft Entra ID"],
  ["Governance", GovernancePage, "Applications"],
  ["Recommendations", RecommendationsPage, "Identity"],
] as const)("%s", (_, Page, tab) => {
  it.each(["viewer", "finance"] as const)(
    "%s: no tab and no request, also by a direct link",
    async (role) => {
      nav.params = `tab=identity&connection=${northstar().id}`;
      const asked = vi.fn(() => Promise.reject(new Error("refused")));
      show(
        <Page />,
        {
          directoryChecks: asked,
          directoryFindings: asked,
          listDirectoryChanges: asked,
          searchDirectory: asked,
        },
        role,
      );
      await screen.findAllByRole("heading");
      expect(screen.queryByRole("tab", { name: tab })).toBeNull();
      expect(asked).not.toHaveBeenCalled();
    },
  );

  it("without a directory it says what is missing", async () => {
    nav.params = "tab=identity";
    show(<Page />, { listGraphConnections: () => Promise.resolve([]) });
    expect(await screen.findByText(/need a Microsoft Graph connection/)).toBeVisible();
  });
});

describe("Security: identity checks", () => {
  it("each finding has its evidence, its read and the way to the application", async () => {
    nav.params = `tab=identity&check=high_impact&connection=${northstar().id}`;
    show(<SecurityPage />);
    const link = await screen.findByRole("link", { name: "northstar-deploy-pipeline" });
    expect(link).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/app\/identity\?tab=applications&view=enterprise&.*&object=/),
    );
    const row = within(link.closest("tr")!);
    expect(row.getByText("Application.ReadWrite.All")).toBeVisible();
    // What this permission allows, not what its group of permissions can do.
    expect(
      row.getByText(/^Create, read, update and delete app registrations and enterprise/),
    ).toBeVisible();
    expect(screen.getByRole("columnheader", { name: "Granted to the enterprise application" }));
    expect(within(screen.getByRole("tabpanel")).queryByText(/critical|severity|score/i)).toBeNull();
  });

  it("'none' is said only when every application was read", async () => {
    nav.params = "tab=identity&check=no_owner";
    const empty = { directoryFindings: () => Promise.resolve({ rows: [], total: 0 }) };
    const all = show(<SecurityPage />, { ...only({ noOwner: 0 }), ...empty });
    expect(await screen.findByText("None in the last complete read.")).toBeVisible();
    all.unmount();
    const some = show(<SecurityPage />, { ...only({ noOwner: 0, ownersRead: 2 }), ...empty });
    expect(await screen.findByText("None among the applications that were read.")).toBeVisible();
    expect(screen.getByText(/Known for 2 of/)).toBeVisible();
    some.unmount();
    show(<SecurityPage />, { ...only({ noOwner: 0, ownersRead: 0 }), ...empty });
    expect(await screen.findByText(/^Nothing is known yet/)).toBeVisible();
  });

  it.each([
    ["failed", { status: "error", message: "No answer" }, /the latest synchronization did not/],
    ["is old", { status: "available" }, /: no newer read\./],
  ])("a complete read whose successor %s is not called current", async (_, status, why) => {
    const at = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const old = { ...status, checkedAt: at, lastCompleteAt: at };
    const c = {
      ...northstar(),
      capabilities: {
        ...northstar().capabilities,
        directory_applications: old,
        directory_application_owners: old,
      },
    };
    const reads = {
      ...only({ noOwner: 0, expired: 0, expiring: 0, highImpact: 0 }),
      listGraphConnections: () => Promise.resolve([c]),
      directoryFindings: () => Promise.resolve({ rows: [], total: 0 }),
    };
    nav.params = "tab=identity&check=no_owner";
    const security = show(<SecurityPage />, reads);
    expect(await screen.findByText(/^None in the last complete read, which is not/)).toBeVisible();
    expect(screen.getByRole("list", { name: "Not fully read" })).toHaveTextContent(why);
    security.unmount();
    nav.params = "tab=identity";
    const advice = show(<RecommendationsPage />, reads);
    expect(
      await screen.findByText("The identity checks found nothing in what was read so far."),
    ).toBeVisible();
    advice.unmount();
    show(<GovernancePage />, reads);
    const card = within(await screen.findByTestId(`governance-${c.id}`));
    // The same sentence of several checks stands once.
    expect(card.getAllByText(why)).toHaveLength(1);
  });

  it.each([
    ["Security", SecurityPage, "check=no_owner"],
    ["Changes", ChangesPage, "area=member"],
  ] as const)(
    "%s: a directory that is not available is said, never replaced by all the others",
    async (_, Page, more) => {
      nav.params = `tab=identity&${more}&connection=00000000-0000-4000-8000-00000000eeee`;
      const asked = vi.fn(() => Promise.reject(new Error("not asked")));
      show(<Page />, { directoryFindings: asked, listDirectoryChanges: asked });
      expect(await screen.findByText(/^This directory is not available/)).toBeVisible();
      expect(screen.queryByRole("table")).toBeNull();
      expect(asked).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Show all directories" }));
      expect(String(nav.replace.mock.lastCall![0])).not.toContain("connection=");
    },
  );

  it("a directory that cannot be looked up elsewhere still has a way back", async () => {
    nav.params = "tab=identity&connection=00000000-0000-4000-8000-00000000eeee";
    const [one] = graph;
    window.localStorage.setItem("test", JSON.stringify({ clientId: one!.clientId }));
    show(<SecurityPage />, {
      listGraphConnections: (clientId: string | null) =>
        clientId ? repo.listGraphConnections(clientId) : Promise.reject(new Error("no answer")),
    });
    expect(await screen.findByText(/could not be loaded/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Show all directories" })).toBeVisible();
  });

  it("another check or directory is one change of the address", async () => {
    nav.params = `tab=identity&check=expired&connection=${northstar().id}`;
    show(<SecurityPage />);
    fireEvent.click(await screen.findByRole("radio", { name: /^No owner/ }));
    expect(nav.replace).toHaveBeenLastCalledWith(
      `/app/page?tab=identity&check=no_owner&connection=${northstar().id}`,
      { scroll: false },
    );
  });
});

describe("Recommendations: identity", () => {
  it("one advice per check, with the number per directory and Microsoft's guidance", async () => {
    nav.params = "tab=identity";
    show(<RecommendationsPage />);
    const card = within(await screen.findByTestId("advice-no_owner"));
    expect(card.getByRole("link", { name: /^Microsoft Learn/ })).toHaveAttribute(
      "href",
      expect.stringMatching(/^https:\/\/learn\.microsoft\.com\//),
    );
    expect(card.getByRole("link", { name: /^1 in Northstar Entra ID/ })).toHaveAttribute(
      "href",
      `/app/security?tab=identity&check=no_owner&connection=${northstar().id}`,
    );
    expect(screen.getByText(/They are not Azure Advisor recommendations/)).toBeVisible();
  });

  it("nothing found is not the same as nothing read", async () => {
    nav.params = "tab=identity";
    const zero = { expired: 0, expiring: 0, noOwner: 0, highImpact: 0 };
    const all = show(<RecommendationsPage />, only(zero));
    expect(
      await screen.findByText("The identity checks found nothing in the last complete read."),
    ).toBeVisible();
    all.unmount();
    show(<RecommendationsPage />, only({ ...zero, grantsRead: 1 }));
    expect(
      await screen.findByText("The identity checks found nothing in what was read so far."),
    ).toBeVisible();
    expect(screen.getByText(/^Data of Northstar Entra ID is incomplete/)).toBeVisible();
  });
});

describe("Governance: applications", () => {
  it("numbers per directory, said to be CloudLedger's own", async () => {
    nav.params = "tab=identity";
    show(<GovernancePage />);
    const card = within(await screen.findByTestId(`governance-${northstar().id}`));
    for (const label of ["Two or more owners", "One owner"])
      expect(card.getByText(label)).toBeVisible();
    expect(screen.getByText(/This is not Azure Policy compliance/)).toBeVisible();
  });
});

describe("Changes: Microsoft Entra ID", () => {
  it("a change links to its object and says what is not known", async () => {
    nav.params = `tab=identity&connection=${northstar().id}`;
    show(<ChangesPage />);
    const link = (await screen.findAllByRole("link", { name: "Platform engineers" }))[0]!;
    const row = within(link.closest("tr")!);
    fireEvent.click(row.getByRole("button", { name: /^Details/ }));
    expect(await screen.findByText(/^Added \(1\)$/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^About this data/ }));
    expect(await screen.findByText(/Who made a change is not read/)).toBeVisible();
  });

  it("the link of a notification opens what it is about", async () => {
    nav.params = `tab=identity&connection=${northstar().id}&area=granted_permission`;
    const asked = vi.fn((q: Parameters<EstateRepository["listDirectoryChanges"]>[0]) =>
      repo.listDirectoryChanges(q),
    );
    show(<ChangesPage />, { listDirectoryChanges: asked });
    await screen.findByText(/^Permission granted: Application\.ReadWrite\.All/);
    expect(asked.mock.lastCall![0]).toMatchObject({
      connectionId: northstar().id,
      area: "granted_permission",
    });
    expect(screen.getByRole("combobox", { name: "What changed" })).toHaveTextContent(
      "Granted permissions",
    );
  });

  it("the link of the Action Center shows only what it counted", async () => {
    nav.params = `tab=identity&connection=${northstar().id}&area=high_impact&action=added`;
    const asked = vi.fn((q: Parameters<EstateRepository["listDirectoryChanges"]>[0]) =>
      repo.listDirectoryChanges(q),
    );
    show(<ChangesPage />, { listDirectoryChanges: asked });
    await screen.findByText(/^Permission granted: Application\.ReadWrite\.All/);
    expect(asked.mock.lastCall![0]).toMatchObject({
      area: "granted_permission",
      action: "added",
      highImpact: true,
    });
    expect(screen.getByRole("combobox", { name: "What changed" })).toHaveTextContent(
      "High-impact permissions",
    );
    expect(screen.getByRole("combobox", { name: "Period" })).toHaveTextContent("Last 30 days");
  });

  it("one object: its whole history, whatever the period", async () => {
    const [change] = (
      await repo.listDirectoryChanges({ connectionId: northstar().id, area: "member" })
    ).rows;
    nav.params = `tab=identity&connection=${northstar().id}&object=${change!.objectId}`;
    const asked = vi.fn((q: Parameters<EstateRepository["listDirectoryChanges"]>[0]) =>
      repo.listDirectoryChanges(q),
    );
    show(<ChangesPage />, { listDirectoryChanges: asked });
    expect(await screen.findByText(/^Changes of one object: Platform engineers/)).toBeVisible();
    expect(asked.mock.lastCall![0]).toMatchObject({ objectId: change!.objectId, from: null });
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    await waitFor(() => expect(String(nav.replace.mock.lastCall![0])).not.toContain("object="));
  });

  it("no values of people and no file with their names", async () => {
    nav.params = "tab=identity";
    show(<ChangesPage />);
    await screen.findAllByRole("link", { name: /Rosa Winter/ });
    expect(screen.queryByRole("button", { name: /CSV/i })).toBeNull();
    const { rows } = await repo.listDirectoryChanges({ pageSize: 500 });
    for (const c of rows.filter((x) => x.objectType === "user"))
      expect(Object.values(c.details.fields ?? {}).every((v) => v === null)).toBe(true);
  });
});

it("every check has its own words", () => {
  expect(new Set(DIRECTORY_CHECKS).size).toBe(4);
});
