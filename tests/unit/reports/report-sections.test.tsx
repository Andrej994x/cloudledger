import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ReportBody } from "@/features/reports/report-view";
import type { ReportCsv } from "@/features/reports/report-parts";
import type { ReportParams } from "@/features/reports/report-types";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import type { Connection, GraphConnection, ReportType } from "@/lib/domain/types";
import { PERMISSIONS, ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * O-3: a report section never disappears and an unread source never becomes a zero. The reports
 * run on the synthetic demo data; single reads fail, wait, or belong to a source nobody read.
 */
vi.mock("@/components/shared/charts", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  TimeSeriesChart: () => null,
}));

let repo: EstateRepository;
let workspace: Workspace;
beforeAll(() => {
  const data = generateDemoDataset(new Date());
  repo = new DemoRepository(data, memoryOverlayStore());
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  workspace = {
    mode: "demo",
    basePath: "/demo",
    organization: data.organization,
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "owner",
    permissions: PERMISSIONS,
    memberships: [],
  };
});

type Overrides = Partial<Record<keyof EstateRepository, (...args: never[]) => unknown>>;
/** The demo repository with some of its reads replaced. */
const withReads = (o: Overrides) =>
  new Proxy(repo, {
    get(target, key, receiver) {
      const replaced = o[key as keyof EstateRepository];
      if (replaced) return replaced;
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as EstateRepository;

const fails = () => Promise.reject(new Error("The read failed"));
const never = () => new Promise(() => {});
/** The demo connections as if no synchronization had read anything. */
const unread = async () =>
  (await repo.listConnections(null)).map((c): Connection => ({ ...c, capabilities: {} }));

function show(
  type: ReportType,
  overrides: Overrides = {},
  { role = "owner", ...over }: { role?: Role } & Partial<ReportParams> = {},
) {
  let csv: ReportCsv | null = null;
  let ready = false;
  const params: ReportParams = {
    type,
    client: null,
    subscription: null,
    project: null,
    environment: null,
    from: "2026-11-01",
    to: "2026-11-30",
    ...over,
  };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider
        workspace={{ ...workspace, role, permissions: ROLE_PERMISSIONS[role] }}
        repository={withReads(overrides)}
      >
        <ReportBody
          params={params}
          toolbar={(c, r) => {
            csv = c;
            ready = r;
            return null;
          }}
        />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
  return { csv: () => csv, ready: () => ready };
}
const section = async (title: string | RegExp) =>
  within((await screen.findByRole("heading", { name: title })).closest("section")!);
const tile = (s: Awaited<ReturnType<typeof section>>, label: string) =>
  s.getByText(label, { selector: "dt" }).closest("div")!;

describe("a section that could not be loaded stays in the report (O-3)", () => {
  const cases: [ReportType, string, Overrides][] = [
    ["security_posture", "Defender plans and access (Microsoft)", { listProviderRecords: fails }],
    [
      "operational_health",
      "Alerts, backup, updates and maintenance (Microsoft)",
      { listMonitorAlerts: fails },
    ],
    ["governance", "Azure Policy and management locks (Microsoft)", { listProviderRecords: fails }],
    [
      "infrastructure_changes",
      "Azure Resource Graph change history",
      { listProviderRecords: fails },
    ],
    ["monthly_cost", "Forecast (Microsoft)", { listCostForecast: fails }],
    ["executive", "Forecast (Microsoft)", { listCostForecast: fails }],
    ["executive", "Budgets", { listBudgets: fails }],
  ];
  it.each(cases)("%s: %s", async (type, title, overrides) => {
    const report = show(type, overrides);
    const s = await section(title);
    expect(s.getByText("This section could not be loaded")).toBeInTheDocument();
    expect(s.getByText(/does not mean that there is nothing to report/)).toBeInTheDocument();
    expect(s.queryByText(/^0$|None|No active budgets/)).toBeNull();
    // Named above the report as well, in text that prints.
    const notice = await screen.findByText(/^Not in this report, because it could not be loaded/);
    expect(notice).toHaveTextContent(title);
    expect(notice.closest(".no-print")).toBeNull();
    expect(s.getByText("This section could not be loaded").closest(".no-print")).toBeNull();
    await waitFor(() => expect(report.ready()).toBe(true));
  });

  it("a section that still loads says so, and the report is not ready to print", async () => {
    const report = show("governance", { listProviderRecords: never });
    const s = await section("Azure Policy and management locks (Microsoft)");
    expect(s.getByText("This section has not finished loading.")).toBeInTheDocument();
    expect(await screen.findByText("Required tag coverage")).toBeInTheDocument();
    expect(report.ready()).toBe(false);
  });

  it("a Secure Score that could not be loaded is named, not left empty", async () => {
    show("security_posture", { listSecureScores: fails });
    expect(await screen.findByText("Could not be loaded")).toBeInTheDocument();
    expect(screen.getByText(/^Not in this report/)).toHaveTextContent("Microsoft Secure Score");
  });

  it.each([
    ["executive", { listFindings: fails }],
    ["client_infrastructure", { listSubscriptions: fails }],
    ["monthly_cost", { costSummary: fails }],
    ["security_posture", { listFindings: fails }],
    ["operational_health", { listHealthEvents: fails }],
    ["infrastructure_changes", { listChanges: fails }],
    ["optimization", { listRecommendations: fails }],
    ["governance", { listPolicies: fails }],
  ] as [ReportType, Overrides][])(
    "%s: a report whose own data failed says so instead of loading forever",
    async (type, overrides) => {
      const report = show(type, overrides);
      expect(
        (await screen.findAllByText("This section could not be loaded")).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByLabelText("Loading")).toBeNull();
      expect(report.csv()).toBeNull();
    },
  );
});

describe("a source nobody read is not a zero (O-3)", () => {
  const nothing = () => Promise.resolve([]);

  it("security: severities, findings and the CSV say that it was not read", async () => {
    const report = show("security_posture", { listConnections: unread, listFindings: nothing });
    const s = await section("Microsoft security");
    expect(tile(s, "High severity (Microsoft)")).toHaveTextContent("Not read yet");
    expect(tile(s, "High severity (Microsoft)")).not.toHaveTextContent("0");
    const list = await section("Current Defender for Cloud findings open in your workflow");
    expect(
      list.getByText("Defender for Cloud findings have not been read yet."),
    ).toBeInTheDocument();
    const csv = report.csv()!;
    expect(csv.rows).toHaveLength(1);
    expect(csv.columns.at(-1)!.value(csv.rows[0])).toBe(
      "Defender for Cloud findings have not been read yet.",
    );
  });

  it("optimization: no '0 recommendations' without an Advisor read", async () => {
    show("optimization", { listConnections: unread, listRecommendations: nothing });
    const s = await section("Summary");
    expect(tile(s, "Current, open in your workflow")).toHaveTextContent("Not read yet");
    expect(
      screen.queryByText("No current Azure Advisor recommendations open in your workflow."),
    ).toBeNull();
  });

  it("changes: no 'no changes detected' without an inventory read", async () => {
    show("infrastructure_changes", {
      listConnections: unread,
      listChanges: () => Promise.resolve({ rows: [], total: 0 }),
      listProviderRecords: nothing,
    });
    const s = await section("Changes detected by CloudLedger");
    expect(s.getByText("Inventory data has not been read yet.")).toBeInTheDocument();
    const azure = await section("Azure Resource Graph change history");
    expect(azure.getByText("Azure change history has not been read yet.")).toBeInTheDocument();
    expect(screen.queryByText(/No changes detected|recorded no changes/)).toBeNull();
  });

  it("health: no 'no events in this period' without a health read", async () => {
    show("operational_health", { listConnections: unread, listHealthEvents: nothing });
    const s = await section("Health events in period");
    expect(s.getByText(/This does not mean that there were no incidents/)).toBeInTheDocument();
  });

  it("a complete read keeps its zero and its empty answer", async () => {
    const now = new Date().toISOString();
    const read = async () =>
      (await repo.listConnections(null)).map((c): Connection => ({
        ...c,
        capabilities: { defender: { status: "available", checkedAt: now, lastCompleteAt: now } },
      }));
    const report = show("security_posture", { listFindings: nothing, listConnections: read });
    const s = await section("Microsoft security");
    expect(tile(s, "High severity (Microsoft)")).toHaveTextContent(/\)0$/);
    expect(screen.getByText("No current findings open in your workflow.")).toBeInTheDocument();
    expect(report.csv()!.rows).toHaveLength(0);
  });
});

/** Plan 6.4: no list of people, states instead of zeros, and nothing without `identity.view`. */
describe("Microsoft identity report", () => {
  const LINE = "Application credentials (Microsoft Entra ID)";
  const people = async () => {
    const [g] = await repo.listGraphConnections(null);
    const users = await repo.searchDirectory({
      connectionId: g!.id,
      type: "user",
      search: "",
      filter: "returned",
      page: 1,
      pageSize: 100,
    });
    return users!.rows.flatMap((u) => [u.displayName!, u.userPrincipalName!]);
  };
  const graphUnread = async () =>
    (await repo.listGraphConnections(null)).map((c): GraphConnection => ({
      ...c,
      capabilities: {},
    }));

  it("lists each tenant's counts and applications, and no person", async () => {
    const report = show("identity");
    const lists = await section("Lists per tenant");
    expect(lists.getAllByText("Users").length).toBeGreaterThan(1);
    expect(lists.getByText(/Microsoft Graph is not connected for /)).toBeInTheDocument();
    // The refused list has a word and a reason, never a zero.
    const refused = lists.getByText(/Group\.ReadBasic\.All/).closest("tr")!;
    expect(refused).toHaveTextContent("Unavailable");
    expect(refused).not.toHaveTextContent(/\b0\b/);
    const credentials = await section("Application credentials");
    expect(credentials.getAllByText(/Client secret:|Certificate:/).length).toBeGreaterThan(0);
    const csv = report.csv()!;
    const text = csv.rows
      .map((r) => csv.columns.map((c) => String(c.value(r) ?? "")).join("|"))
      .join("\n");
    const page = document.body.textContent!;
    const names = await people();
    expect(names.length).toBeGreaterThan(5);
    for (const n of names) {
      expect(text).not.toContain(n);
      expect(page).not.toContain(n);
    }
    expect(page).not.toContain("NaN");
  });

  it("a list nobody read is not a zero, on the page and in the file", async () => {
    const report = show("identity", {
      listGraphConnections: graphUnread,
      listCredentialAlerts: () => Promise.resolve([]),
    });
    const lists = await section("Lists per tenant");
    expect(lists.getAllByText("Not read yet").length).toBeGreaterThan(3);
    const credentials = await section("Application credentials");
    expect(credentials.getByText(/Not included, because there is no complete read/)).toBeVisible();
    expect(credentials.queryByText(/^None/)).toBeNull();
    expect(credentials.getByText(/^Unknown: no list with application credentials/)).toBeVisible();
    const csv = report.csv()!;
    const count = csv.columns.find((c) => c.header === "Count")!;
    expect(new Set(csv.rows.map((r) => count.value(r)))).toEqual(new Set(["Not read yet"]));
  });

  it("a failed read is named and there is no file", async () => {
    const report = show("identity", { directoryCounts: fails });
    expect((await screen.findAllByText("This section could not be loaded")).length).toBe(1);
    expect(report.csv()).toBeNull();
  });

  it("without Microsoft Graph it says what is needed", async () => {
    show("identity", { listGraphConnections: () => Promise.resolve([]) });
    expect(
      await screen.findByText(/needs the optional Microsoft Graph connection/),
    ).toBeInTheDocument();
  });

  it("is not divided by subscription, project or environment", async () => {
    show("identity", {}, { subscription: "s1" });
    expect(
      await screen.findByText(/a directory belongs to a tenant|belongs to a tenant/),
    ).toBeVisible();
  });

  it.each(["finance", "viewer"] as const)(
    "%s: nothing is asked and nothing is shown",
    async (role) => {
      const asked = vi.fn(() => Promise.resolve([]));
      const o = { directoryCounts: asked, listCredentialAlerts: asked };
      show("identity", o, { role });
      expect(
        await screen.findByText("Your role does not include this report."),
      ).toBeInTheDocument();
      show("executive", o, { role });
      await screen.findAllByRole("heading", { name: "Budgets" });
      expect(screen.queryByRole("heading", { name: LINE })).toBeNull();
      expect(asked).not.toHaveBeenCalled();
    },
  );

  it("Executive summary: one line with the numbers Microsoft's dates give", async () => {
    show("executive");
    const s = await section(LINE);
    expect(s.getByText(/by the dates Microsoft returned/)).toBeInTheDocument();
  });

  it("Executive summary: unread is unknown, a failed read is named, no connection is no line", async () => {
    show("executive", {
      listGraphConnections: graphUnread,
      listCredentialAlerts: () => Promise.resolve([]),
    });
    expect((await section(LINE)).getByText(/^Unknown/)).toBeInTheDocument();
    cleanup();
    show("executive", { listCredentialAlerts: fails });
    expect((await section(LINE)).getByText("This section could not be loaded")).toBeInTheDocument();
    expect(await screen.findByText(/^Not in this report, because/)).toHaveTextContent(LINE);
    cleanup();
    show("executive", { listGraphConnections: () => Promise.resolve([]) });
    await section("Budgets");
    expect(screen.queryByRole("heading", { name: LINE })).toBeNull();
  });
});
