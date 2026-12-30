import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import { sanitizeConfig } from "@/lib/domain/config-diff";
import type { Capability, Connection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/** One record, opened from its list (owner request 2026-12-30): the same order everywhere. */
let query = "";
let params: Record<string, string> = {};
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => "/demo/recommendations",
  useSearchParams: () => new URLSearchParams(query),
  useParams: () => params,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const { RecommendationsPage } = await import("@/features/recommendations/recommendations-page");
const { MonitorAlerts } = await import("@/features/monitoring/monitor-alerts");
const { ConfigurationProperties, propertyLabel } =
  await import("@/features/inventory/configuration-view");
const { ResourceMicrosoftRecords } =
  await import("@/features/inventory/resource-microsoft-records");

const data = generateDemoDataset(new Date());
let repo: EstateRepository;
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture ??= () => false;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  query = "";
  params = {};
  replace.mockClear();
  repo = new DemoRepository(data, memoryOverlayStore());
});

function show(page: ReactNode, role: Role = "admin") {
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  const workspace: Workspace = {
    mode: "demo",
    basePath: "/demo",
    organization: data.organization,
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role,
    permissions: ROLE_PERMISSIONS[role],
    clientAccess: "all",
    memberships: [],
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkspaceProvider workspace={workspace} repository={repo}>
        <ScopeProvider storageKey="t">{page}</ScopeProvider>
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
  return client;
}

describe("a recommendation", () => {
  const open = async (role?: Role) => {
    const rec = (await repo.listRecommendations({})).find((r) => r.status === "open")!;
    query = `recommendation=${rec.id}`;
    show(<RecommendationsPage />, role);
    const panel = await screen.findByRole("dialog");
    return { rec, panel, view: within(panel) };
  };

  it("the team's part comes before the technical details, which are closed", async () => {
    const { rec, panel, view } = await open();
    expect(view.getByRole("heading", { level: 2 })).toHaveTextContent(rec.title);
    const status = view.getByLabelText("Status");
    const technical = view.getByText("Technical details");
    expect(status.compareDocumentPosition(technical)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(technical.closest("details")).not.toHaveAttribute("open");
    // The title is said once.
    expect(panel.textContent!.split(rec.title)).toHaveLength(2);
    expect(view.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("saves only what was changed, and keeps what was typed when saving fails", async () => {
    const save = vi
      .spyOn(repo, "updateRecommendation")
      .mockRejectedValueOnce(new Error("Synthetic failure"));
    const { rec, view } = await open();
    fireEvent.change(view.getByLabelText("Note"), { target: { value: "  Planned for March " } });
    expect(view.getByRole("status")).toHaveTextContent("Not saved yet");
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    expect(await view.findByText("Not saved. Try again.")).toBeInTheDocument();
    expect(view.getByLabelText("Note")).toHaveValue("  Planned for March ");
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(view.getByLabelText("Note")).toHaveValue(""));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]).toEqual([rec.id, { note: "Planned for March" }]);
  });

  it("asks before Escape throws a note away", async () => {
    const { panel, view } = await open();
    fireEvent.change(view.getByLabelText("Note"), { target: { value: "Synthetic" } });
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Discard your changes?");
  });

  it("asks too before an earlier record of the same recommendation replaces it", async () => {
    const [first, second] = (await repo.listRecommendations({})).filter((r) => r.status === "open");
    const pair = [first!, second!].map((r) => ({ ...r, providerIdentity: "synthetic-identity" }));
    vi.spyOn(repo, "listRecommendations").mockResolvedValue(pair);
    query = `recommendation=${first!.id}`;
    show(<RecommendationsPage />);
    const view = within(await screen.findByRole("dialog"));
    fireEvent.change(view.getByLabelText("Note"), { target: { value: "Synthetic" } });
    fireEvent.click(await view.findByRole("button", { name: "Current record" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Discard your changes?");
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(replace.mock.calls[0]![0]).toContain(second!.id);
  });

  it("a role without the right sees where it stands and no form", async () => {
    const { view } = await open("viewer");
    expect(view.getByRole("region", { name: "Your team" })).toHaveTextContent("Open");
    expect(view.queryByLabelText("Status")).toBeNull();
    expect(view.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("an alert", () => {
  it("stays open with its note when a refresh takes it out of the list", async () => {
    const alert = (await repo.listMonitorAlerts({ view: "current" }))[0]!;
    // The list of the page does not have it any more; it is known as no longer returned.
    vi.spyOn(repo, "listMonitorAlerts").mockImplementation((q) =>
      Promise.resolve(
        q?.view === "all" ? [{ ...alert, notReturnedSince: new Date().toISOString() }] : [],
      ),
    );
    query = `alert=${alert.id}`;
    show(<MonitorAlerts clientId={null} />);
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("No longer returned by Azure");
    expect(within(panel).getByLabelText("Note")).toBeInTheDocument();
  });

  it("keeps the note also when a refresh has the alert in neither list", async () => {
    const alert = (await repo.listMonitorAlerts({ view: "current" }))[0]!;
    query = `alert=${alert.id}`;
    const client = show(<MonitorAlerts clientId={null} />);
    const note = within(await screen.findByRole("dialog")).getByLabelText("Note");
    fireEvent.change(note, { target: { value: "Asked the team" } });
    const list = vi.spyOn(repo, "listMonitorAlerts").mockResolvedValue([]);
    await client.invalidateQueries();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.querySelectorAll("tbody button")).toHaveLength(0));
    expect(within(screen.getByRole("dialog")).getByLabelText("Note")).toHaveValue("Asked the team");
  });
});

describe("the stored configuration of a resource", () => {
  const secret = "synthetic-secret-value";
  const stored = sanitizeConfig({
    minimumTlsVersion: "1.2",
    publicAccess: false,
    adminPassword: secret,
    nested: { connectionString: secret, enabled: true },
    settings: [{ name: "DB_PASSWORD", value: secret }],
    link: "/subscriptions/x/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet-1",
    empty: null,
  }) as Record<string, unknown>;

  it("both views print the same cleaned values: no secret in either", () => {
    const { container } = render(<ConfigurationProperties properties={stored} />);
    expect(container.innerHTML).not.toContain(secret);
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(within(container).getAllByText("Hidden: may hold a secret")).toHaveLength(1);
    expect(container).toHaveTextContent("Minimum tls version1.2");
    expect(container).toHaveTextContent("Public accessNo");
    // A resource is called by its name; its whole ID is in the title.
    expect(within(container).getByText("vnet-1")).toHaveAttribute("title", stored.link);
    expect(container).toHaveTextContent("Not set");
  });

  it("a key somebody chose stays as it is", () => {
    expect(propertyLabel("hidden-link:/x")).toBe("hidden-link:/x");
    expect(propertyLabel("enableRbacAuthorization")).toBe("Enable rbac authorization");
  });
});

describe("the Microsoft records of a resource", () => {
  const HOUR = 3_600_000;
  const showFor = async (state: (c: Capability) => object | undefined) => {
    const resource = data.resources[0]!;
    const base = data.connections.find((c) => c.id === resource.connectionId)!;
    const names: Capability[] = [
      "monitor_alerts",
      "change_history",
      "locks",
      "policy",
      "backup_items",
      "patch_assessment",
      "maintenance",
      "impacted_resources",
    ];
    const connection = {
      ...base,
      status: "connected",
      capabilities: Object.fromEntries(names.flatMap((n) => (state(n) ? [[n, state(n)]] : []))),
    } as unknown as Connection;
    vi.spyOn(repo, "listConnections").mockResolvedValue([connection]);
    vi.spyOn(repo, "listProviderRecords").mockResolvedValue([]);
    vi.spyOn(repo, "listMonitorAlerts").mockResolvedValue([]);
    show(<ResourceMicrosoftRecords resource={resource} />);
  };
  const at = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
  const read = (hours: number) => ({
    status: "available",
    lastCompleteAt: at(hours),
    checkedAt: at(hours),
  });

  it("says once that there is none, for the sources that were read", async () => {
    await showFor(() => read(1));
    const none = await screen.findByTestId("no-records");
    expect(within(none).getAllByRole("listitem")).toHaveLength(8);
    expect(none).toHaveTextContent("This is not a statement about the state of the resource.");
    expect(screen.queryByTestId("unknown-records")).toBeNull();
  });

  it("each source answers for itself: an unread one is unknown, never none", async () => {
    // Update assessment was read; the maintenance list failed and Service Health was never read.
    await showFor((c) =>
      c === "maintenance"
        ? { status: "error", checkedAt: at(1) }
        : c === "impacted_resources"
          ? undefined
          : read(1),
    );
    const unknown = await screen.findByTestId("unknown-records");
    expect(within(unknown).getAllByRole("listitem")).toHaveLength(2);
    expect(unknown).toHaveTextContent("Scheduled maintenance");
    expect(unknown).toHaveTextContent("Service Health impact");
    const none = screen.getByTestId("no-records");
    expect(none).toHaveTextContent("Update assessment");
    expect(none).not.toHaveTextContent("Scheduled maintenance");
  });

  it("a later attempt that failed is said beside the earlier complete read", async () => {
    await showFor((c) =>
      c === "policy"
        ? { ...read(5), status: "error", message: "HTTP 500", checkedAt: at(1) }
        : read(1),
    );
    const none = await screen.findByTestId("no-records");
    expect(within(none).getAllByText("Latest attempt not complete")).toHaveLength(1);
    expect(within(none).getByText("Azure Policy").closest("li")).toHaveTextContent(
      "Read 5 hours ago",
    );
  });

  it("does not take records that another connection of the client read", async () => {
    const resource = data.resources[0]!;
    const alert = (await repo.listMonitorAlerts({ view: "current" }))[0]!;
    await showFor(() => read(1));
    vi.spyOn(repo, "listMonitorAlerts").mockResolvedValue([
      { ...alert, targetResourceKey: resource.externalId.toLowerCase(), subscriptionId: "another" },
    ]);
    const none = await screen.findByTestId("no-records");
    expect(none).toHaveTextContent("Azure Monitor alerts");
  });
});
