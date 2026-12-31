import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import type { ClassificationRule, Client } from "@/lib/domain/types";
import { ROLE_PERMISSIONS } from "@/lib/permissions";

/**
 * Where a rule, a budget, a policy, an invitation or a report applies (owner request 2026-12-30):
 * the client of the page header is taken over, the whole organization is only ever chosen, and a
 * member with access to some clients is never offered it.
 */
const push = vi.fn();
let scope: Record<string, string | null> = {};
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/demo/projects",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => ({
    clientId: null,
    subscriptionId: null,
    projectId: null,
    environmentId: null,
    setClientId: vi.fn(),
    setRefinement: vi.fn(),
    ...scope,
  }),
}));
const { RuleDialog } = await import("@/features/projects/rule-dialog");
const { ProjectsPage } = await import("@/features/projects/projects-page");
const { BudgetsPage } = await import("@/features/budgets/budgets-page");
const { GovernancePage } = await import("@/features/governance/governance-page");
const { ReportsPage } = await import("@/features/reports/reports-page");

const data = generateDemoDataset(new Date());
let repo: EstateRepository;
let clients: Client[];
beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture ??= () => false;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  clients = await new DemoRepository(data, memoryOverlayStore()).listClients();
});
beforeEach(() => {
  scope = {};
  push.mockClear();
  repo = new DemoRepository(data, memoryOverlayStore());
});

function show(page: ReactNode, access: "all" | "restricted" = "all") {
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  const workspace: Workspace = {
    mode: "demo",
    basePath: "/demo",
    organization: data.organization,
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "admin",
    permissions: ROLE_PERMISSIONS.admin,
    clientAccess: access,
    memberships: [],
  };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repo}>
        {page}
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
/** Opens a list with the keyboard and returns the names of its options. */
async function options(box: HTMLElement): Promise<string[]> {
  fireEvent.keyDown(box, { key: "Enter" });
  return (await screen.findAllByRole("option")).map((o) => o.textContent ?? "");
}
async function pick(box: HTMLElement, name: string | RegExp) {
  await options(box);
  fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" });
}

describe("a new classification rule", () => {
  const fill = async () => {
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Synthetic rule" } });
    fireEvent.change(screen.getByLabelText("Tag name"), { target: { value: "env" } });
    fireEvent.change(screen.getByLabelText("Tag value"), { target: { value: "prod" } });
    await screen.findByLabelText("Assign environment");
    await pick(screen.getByLabelText("Assign environment"), /Production/);
    fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
  };

  it("takes over the client of the header and saves exactly that", async () => {
    const save = vi.spyOn(repo, "saveClassificationRule");
    const client = clients[1]!;
    show(<RuleDialog rule={null} scopeClientId={client.id} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText("Applies to")).toHaveTextContent(client.name));
    await fill();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].clientId).toBe(client.id);
  });

  it("with all clients in the header it asks, and saves nothing until somebody chose", async () => {
    const save = vi.spyOn(repo, "saveClassificationRule");
    show(<RuleDialog rule={null} scopeClientId={null} onClose={vi.fn()} />);
    const applies = await screen.findByLabelText("Applies to");
    expect(applies).toHaveTextContent("Choose a client or all clients");
    await fill();
    await waitFor(() => expect(applies).toBeInvalid());
    expect(save).not.toHaveBeenCalled();
    await pick(applies, /^Whole organization/);
    expect(await screen.findByText(/This rule applies to every client/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].clientId).toBeNull();
  });

  it("a member with access to some clients is not offered the whole organization", async () => {
    show(<RuleDialog rule={null} scopeClientId={null} onClose={vi.fn()} />, "restricted");
    const offered = await options(await screen.findByLabelText("Applies to"));
    expect(offered).toEqual(expect.arrayContaining(clients.map((c) => c.name)));
    expect(offered.join()).not.toContain("Whole organization");
  });

  it("asks before what was typed is thrown away, and only then", async () => {
    const close = vi.fn();
    show(<RuleDialog rule={null} scopeClientId={null} onClose={close} />);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Synthetic" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByLabelText("Name")).toHaveValue("Synthetic");
    // "Cancel" is the decision itself.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("the preview of the rules", () => {
  it("applies only what is on the screen: a change in between shows the new list", async () => {
    const resource = (await repo.listResources({ pageSize: 50 })).rows.find(
      (r) => r.environmentSource !== "manual" && r.projectSource !== "manual",
    )!;
    const [first, second] = (await repo.listEnvironments()).filter(
      (e) => e.id !== resource.environmentId,
    );
    const rule = (environmentId: string): ClassificationRule => ({
      id: "synthetic-rule",
      clientId: null,
      name: "Synthetic rule",
      matchType: "name_pattern",
      matchKey: null,
      matchValue: resource.name,
      projectId: null,
      environmentId,
      priority: 1,
      enabled: true,
      createdAt: new Date().toISOString(),
    });
    const listed = vi.spyOn(repo, "listClassificationRules");
    listed.mockResolvedValue([rule(first!.id)]);
    const apply = vi.spyOn(repo, "applyClassification").mockResolvedValue(1);
    show(<ProjectsPage />);
    const preview = await screen.findByRole("button", { name: "Preview changes" });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.click(preview);
    await screen.findByRole("button", { name: "Apply" });
    // Somebody else changes the rule while the list is open.
    listed.mockResolvedValue([rule(second!.id)]);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Action failed", {
        description: expect.stringMatching(/^Nothing was changed\./) as string,
      }),
    );
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(apply).toHaveBeenCalledOnce());
    const sent = (
      apply.mock.calls as unknown as [{ id: string; environment_id: string }[]][]
    )[0]![0];
    expect(sent.find((c) => c.id === resource.id)?.environment_id).toBe(second!.id);
  });
});

describe("a new budget", () => {
  const open = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "New budget" }));
    return within(await screen.findByRole("dialog"));
  };

  it("takes over the client of the header; thresholds are picked, not typed", async () => {
    const save = vi.spyOn(repo, "saveBudget");
    const client = clients[0]!;
    scope = { clientId: client.id };
    show(<BudgetsPage />);
    const dialog = await open();
    expect(dialog.getByLabelText("Scope")).toHaveTextContent("Client");
    expect(dialog.getByLabelText("Client")).toHaveTextContent(client.name);
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Synthetic budget" } });
    fireEvent.change(dialog.getByLabelText("Amount"), { target: { value: "2000" } });
    const thresholds = within(dialog.getByRole("group", { name: "Alert thresholds" }));
    fireEvent.click(thresholds.getByRole("button", { name: "50%" }));
    fireEvent.change(dialog.getByLabelText("Another percentage"), { target: { value: "95" } });
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    expect(thresholds.getByRole("button", { name: "95%" })).toHaveAttribute("aria-pressed", "true");
    // What the percentages mean for this amount.
    expect(dialog.getByText(/^That is .*1,600.*1,900.*2,000/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Create budget" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0]).toMatchObject({
      scopeType: "client",
      clientId: client.id,
      thresholds: [80, 95, 100],
    });
  });

  it("asks what it covers when the header shows all clients", async () => {
    const save = vi.spyOn(repo, "saveBudget");
    show(<BudgetsPage />);
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Synthetic budget" } });
    fireEvent.change(dialog.getByLabelText("Amount"), { target: { value: "10" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create budget" }));
    expect(await dialog.findByText("Choose what this budget covers")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("refuses a percentage that is no threshold and says why", async () => {
    show(<BudgetsPage />);
    const dialog = await open();
    for (const wrong of ["0", "201", "12.5", "abc"]) {
      fireEvent.change(dialog.getByLabelText("Another percentage"), { target: { value: wrong } });
      fireEvent.click(dialog.getByRole("button", { name: "Add" }));
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "Enter a whole percentage from 1 to 200.",
      );
    }
    // Without any threshold the budget is not saved.
    for (const n of ["50%", "80%", "100%"])
      fireEvent.click(dialog.getByRole("button", { name: n }));
    fireEvent.change(dialog.getByLabelText("Another percentage"), { target: { value: "" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create budget" }));
    expect(await dialog.findByText("Choose at least one threshold")).toBeInTheDocument();
  });

  it("a percentage that was typed and not added is saved, refused or asked about, never lost", async () => {
    const save = vi.spyOn(repo, "saveBudget");
    scope = { clientId: clients[0]!.id };
    show(<BudgetsPage />);
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText("Another percentage"), { target: { value: "201" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Synthetic budget" } });
    fireEvent.change(dialog.getByLabelText("Amount"), { target: { value: "2000" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create budget" }));
    expect(await dialog.findByText("Enter whole percentages from 1 to 200.")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText("Another percentage"), { target: { value: "110 %" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create budget" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].thresholds).toEqual([50, 80, 100, 110]);
  });

  it("without budgets the page offers one action, not two", async () => {
    vi.spyOn(repo, "listBudgets").mockResolvedValue([]);
    show(<BudgetsPage />);
    await screen.findByText(/No budgets/);
    expect(screen.getAllByRole("button", { name: /budget/i })).toHaveLength(1);
  });
});

describe("the organization's policy", () => {
  it.each([
    ["all", 1],
    ["restricted", 0],
  ] as const)("with access to %s clients: %i button for the default", async (access, n) => {
    scope = { clientId: clients[0]!.id };
    show(<GovernancePage />, access);
    await screen.findByRole("button", { name: /client override/ });
    expect(screen.queryAllByRole("button", { name: "Edit organization default" })).toHaveLength(n);
  });
});

describe("a report of Microsoft Entra directories", () => {
  it("offers no filter that cannot narrow a directory and sends none", async () => {
    const client = (await repo.listGraphConnections(null))[0]!.clientId;
    const [subscription] = await repo.listSubscriptions(client);
    scope = { clientId: client, subscriptionId: subscription!.id };
    const record = vi.spyOn(repo, "recordReport");
    show(<ReportsPage />);
    expect(await screen.findByLabelText("Subscription")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Microsoft identity/ }));
    for (const label of ["Subscription", "Project", "Environment"])
      expect(screen.queryByLabelText(label)).toBeNull();
    const covers = screen.getByTestId("report-directories");
    const own = await repo.listGraphConnections(client);
    await waitFor(() => expect(covers).toHaveTextContent(`All directories (${own.length})`));
    fireEvent.click(screen.getByRole("button", { name: "Open report" }));
    await waitFor(() => expect(push).toHaveBeenCalledOnce());
    // The subscription of the header would have made this report empty.
    expect(push.mock.calls[0]![0]).toContain(`client=${client}`);
    expect(push.mock.calls[0]![0]).not.toMatch(/subscription|project|environment/);
    expect(record.mock.calls[0]![0].scope).toEqual({
      subscriptionId: null,
      projectId: null,
      environmentId: null,
      connectionId: null,
    });
    // Another report has its filters back, with the scope of the header.
    fireEvent.click(screen.getByRole("button", { name: /^Governance/ }));
    expect(screen.getByLabelText("Subscription")).toHaveTextContent(subscription!.displayName);
  });

  it("one directory of several can be chosen, and the request names it (H-09)", async () => {
    const [first] = await repo.listGraphConnections(null);
    const own = await repo.listGraphConnections(first!.clientId);
    expect(own.length).toBeGreaterThan(1);
    scope = { clientId: first!.clientId };
    const record = vi.spyOn(repo, "recordReport");
    show(<ReportsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Microsoft identity/ }));
    const select = await screen.findByLabelText("Directory");
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: own[1]!.displayName }));
    fireEvent.click(screen.getByRole("button", { name: "Open report" }));
    await waitFor(() => expect(push).toHaveBeenCalledOnce());
    expect(push.mock.calls[0]![0]).toContain(`directory=${own[1]!.id}`);
    expect(record.mock.calls[0]![0].scope).toMatchObject({ connectionId: own[1]!.id });
  });

  it("all clients of a member with access to some are called that", async () => {
    show(<ReportsPage />, "restricted");
    expect(await screen.findByLabelText("Client")).toHaveTextContent(
      "All clients you have access to",
    );
  });
});
