import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ReportBody } from "@/features/reports/report-view";
import type { ReportCsv } from "@/features/reports/report-parts";
import { reportParamsSchema, type ReportParams } from "@/features/reports/report-types";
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
    clientAccess: "all",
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
/** `n` applications of one list of each connection with an expired credential, as one page. */
const expiredRows = (
  connections: readonly { id: string }[],
  type: "application" | "service_principal",
  n: number,
) => {
  const rows = connections.flatMap((c) =>
    Array.from({ length: n }, (_, i) => ({ id: `${c.id}-${i}`, connectionId: c.id, type })),
  );
  return { rows, total: rows.length };
};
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
    directory: null,
    from: "2026-11-01",
    to: "2026-11-30",
    ...over,
  } as ReportParams;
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

  const values = (csv: ReportCsv) => {
    const column = (h: string) => csv.columns.find((c) => c.header === h)!;
    return csv.rows.map((r) => (h: string) => String(column(h).value(r) ?? ""));
  };

  it("lists each tenant's counts and applications, and no person", async () => {
    const report = show("identity");
    const lists = await section("Lists per directory");
    expect(lists.getAllByText("Users").length).toBeGreaterThan(1);
    expect(lists.getByText(/Microsoft Graph is not connected for /)).toBeInTheDocument();
    // The refused list has a word and a reason, never a zero.
    const refused = lists.getByText(/Group\.ReadBasic\.All/).closest("tr")!;
    expect(refused).toHaveTextContent("Unavailable");
    expect(refused).not.toHaveTextContent(/\b0\b/);
    const credentials = await section("Application credentials");
    // Every line says which object holds the credential, on the page and in the file.
    const held = /^(App registration|Enterprise application) · (Client secret|Certificate)/;
    const lines = credentials.getAllByText(/Client secret:|Certificate:/);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toHaveTextContent(held);
    const csv = report.csv()!;
    const credential = csv.columns.find((c) => c.header === "Credential")!;
    const inFile = csv.rows.map((r) => String(credential.value(r) ?? "")).filter(Boolean);
    expect(inFile).toHaveLength(lines.length);
    for (const value of inFile) expect(value).toMatch(held);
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
    const lists = await section("Lists per directory");
    expect(lists.getAllByText("Not read yet").length).toBeGreaterThan(3);
    const credentials = await section("Application credentials");
    // Said for each directory by itself.
    expect(
      credentials.getAllByText(/Not included, because there is no complete read/),
    ).toHaveLength((await repo.listGraphConnections(null)).length);
    expect(credentials.queryByText(/^None/)).toBeNull();
    expect(credentials.getByText(/^Unknown: no list with application credentials/)).toBeVisible();
    const csv = report.csv()!;
    const count = csv.columns.find((c) => c.header === "Count")!;
    const kind = csv.columns[0]!;
    const listed = csv.rows.filter((r) => kind.value(r) === "List");
    expect(new Set(listed.map((r) => count.value(r)))).toEqual(new Set(["Not read yet"]));
    // Nor is a count of expired credentials given for a list nobody read, or one of its owners.
    expect(new Set(csv.rows.map((r) => kind.value(r)))).toEqual(
      new Set(["List", "Applications and groups", "Directory not connected"]),
    );
    const facts = csv.rows.filter((r) => kind.value(r) === "Applications and groups");
    expect(new Set(facts.map((r) => count.value(r)))).toEqual(new Set(["Not read yet"]));
  });

  it("names both directories of a client, and the one that is not connected as not included", async () => {
    const report = show("identity");
    const lists = await section("Lists per directory");
    for (const name of ["Northstar Entra ID", "Northstar Customers"])
      expect(lists.getAllByText(name).length).toBeGreaterThan(0);
    const found = within(lists.getByTestId("report-found-directories"));
    expect(found.getByText(/not connected, and therefore not in this report/)).toBeVisible();
    expect(found.getByText(/meridian-shoppers\.example/)).toHaveTextContent(
      /Source: Azure inventory, .*Status: Not connected to Microsoft Graph/,
    );
    expect(found.getByText(/This list can be incomplete/)).toBeVisible();
    const csv = report.csv()!;
    const value = (r: (typeof csv.rows)[number], h: string) =>
      String(csv.columns.find((c) => c.header === h)!.value(r) ?? "");
    const directories = new Set(csv.rows.map((r) => value(r, "Directory")));
    for (const d of ["Northstar Entra ID", "Northstar Customers", "meridian-shoppers.example"])
      expect(directories).toContain(d);
    expect(csv.rows.every((r) => /^[0-9a-f-]{36}$/.test(value(r, "Tenant ID")))).toBe(true);
  });

  it("one directory: nothing of another one is in the report or the file (H-09)", async () => {
    const [one] = await repo.listGraphConnections(null);
    const report = show("identity", {}, { directory: one!.id });
    await section("Applications and groups");
    const csv = report.csv()!;
    const tenant = csv.columns.find((c) => c.header === "Tenant ID")!;
    expect(new Set(csv.rows.map((r) => tenant.value(r)))).toEqual(new Set([one!.externalTenantId]));
    expect(screen.queryByTestId("report-found-directories")).toBeNull();
    expect(document.body).not.toHaveTextContent("Northstar Customers");
  });

  it("owners and permissions: a number with what it covers, never a zero for the unread", async () => {
    show("identity");
    const facts = await section("Applications and groups");
    expect(facts.getAllByText("App registrations without an owner").length).toBeGreaterThan(1);
    cleanup();
    // The lists were read, the owners and permissions of no application were.
    const checks = await repo.directoryChecks(null);
    const report = show("identity", {
      directoryChecks: () =>
        Promise.resolve(
          new Map(
            [...checks].map(([id, n]) => [id, { ...n, ownersRead: 0, noOwner: 0, grantsRead: 0 }]),
          ),
        ),
    });
    await section("Applications and groups");
    const rows = values(report.csv()!).filter(
      (v) => v("List, count or application") === "App registrations without an owner",
    );
    expect(rows.length).toBeGreaterThan(1);
    for (const v of rows) expect(v("Count")).toBe("Not read yet");
  });

  it("owners that cannot be loaded are said, and the rest of the report stays", async () => {
    show("identity", { directoryChecks: fails });
    const s = await section("Applications and groups");
    expect(s.getByText("Owners, permissions and members could not be loaded.")).toBeVisible();
    expect(await screen.findByRole("heading", { name: "Lists per directory" })).toBeVisible();
  });

  it("credentials that expired long ago are counted although no alert names them", async () => {
    const [first] = await repo.listGraphConnections(null);
    const asked = vi.fn(() => Promise.resolve(expiredRows([first!], "application", 3)));
    show("identity", {
      listGraphConnections: () => Promise.resolve([first!]),
      listCredentialAlerts: () => Promise.resolve([]),
      expiredApplications: asked,
    });
    const s = await section("Application credentials");
    expect(s.getByText(/^None/)).toBeVisible();
    expect(s.getByText(/expired credential of any age, including earlier ones/)).toBeVisible();
    expect(s.getByText(/: 3 app registrations$/)).toBeVisible();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("when that count or Azure cannot be read, it is said and the report stays", async () => {
    show("identity", { expiredApplications: fails, listResources: fails });
    const s = await section("Application credentials");
    expect(s.getByText(/^Whether credentials expired earlier than that could not/)).toBeVisible();
    const lists = await section("Lists per directory");
    expect(
      lists.getByText("Whether Azure names further directories could not be read."),
    ).toBeVisible();
  });

  it("numbers that could not be read are missing for every list, never zero or 'none'", async () => {
    const report = show("identity", { expiredApplications: fails });
    const s = await section("Application credentials");
    expect(s.getByText(/^Whether credentials expired earlier than that could not/)).toBeVisible();
    expect(
      s.getAllByText(/: app registrations and enterprise applications$/).length,
    ).toBeGreaterThan(0);
    expect(s.queryByText(/: \d+ (app registration|enterprise application)/)).toBeNull();
    const csv = report.csv()!;
    const value = (header: string, r: unknown) =>
      csv.columns.find((c) => c.header === header)!.value(r);
    const numbers = csv.rows
      .filter((r) => value("Record", r) === "Applications with an expired credential")
      .map((r) => `${value("List, count or application", r)}: ${value("Count", r)}`);
    expect(new Set(numbers)).toEqual(
      new Set(["App registrations: Not available", "Enterprise applications: Not available"]),
    );
    cleanup();
    show("executive", {
      listCredentialAlerts: () => Promise.resolve([]),
      expiredApplications: fails,
    });
    const line = await section("Application credentials (Microsoft Entra ID)");
    expect(
      line.getAllByText(
        /of app registrations and enterprise applications expired earlier than that could not/,
      ).length,
    ).toBe(3);
    expect(line.queryByText(/^No expired credential/)).toBeNull();
  });

  it("what is missing or old is said for its directory, not for all of them (C-13)", async () => {
    const all = await repo.listGraphConnections(null);
    const [a, b] = all.filter((c) => c.displayName.startsWith("Northstar"));
    show("identity", {
      listGraphConnections: () =>
        Promise.resolve([
          {
            ...a!,
            capabilities: { ...a!.capabilities, directory_service_principals: undefined },
          },
          b!,
        ]),
    });
    const s = await section("Application credentials");
    const note = s.getByText(/Not included, because there is no complete read/);
    expect(note).toHaveTextContent(`${a!.displayName}: `);
    expect(note).toHaveTextContent("enterprise applications");
    expect(note).not.toHaveTextContent(b!.displayName);
  });

  it("no group whose members were read is no number of groups", async () => {
    const all = await repo.listGraphConnections(null);
    const c = all.find((x) => x.capabilities.directory_groups?.lastCompleteAt)!;
    const n = (await repo.directoryChecks(null)).get(c.id)!;
    const line = "Groups whose members were read completely";
    const count = async (read: number, partial: number) => {
      const report = show("identity", {
        listGraphConnections: () => Promise.resolve([c]),
        directoryChecks: () =>
          Promise.resolve(new Map([[c.id, { ...n, membersRead: read, membersPartial: partial }]])),
      });
      await section("Applications and groups");
      const row = values(report.csv()!).find((v) => v("List, count or application") === line)!;
      cleanup();
      return [row("Count"), row("State")] as const;
    };
    expect((await count(0, 0))[0]).toBe("Not read yet");
    // Some were read, none of them completely: that is a zero.
    const [none, state] = await count(0, 1);
    expect(none).toBe("0");
    expect(state).toContain(`0 of ${n.groups}`);
  });

  it("a number from an older read says so in the file, like on the page", async () => {
    const alerts = await repo.listCredentialAlerts(null);
    const all = await repo.listGraphConnections(null);
    const old = all.find((c) => alerts.some((a) => a.connectionId === c.id))!;
    const at = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const failed = { status: "error", checkedAt: at, lastCompleteAt: at, message: "No answer" };
    const report = show("identity", {
      listGraphConnections: () =>
        Promise.resolve([
          {
            ...old,
            capabilities: {
              ...old.capabilities,
              directory_applications: failed,
              directory_service_principals: failed,
            },
          },
        ]),
    });
    const s = await section("Applications and groups");
    expect(s.getAllByText(/the latest synchronization did not read it again/).length).toBe(9);
    const rows = values(report.csv()!);
    const of = (record: string) => rows.filter((v) => v("Record") === record);
    for (const v of of("Applications and groups")) {
      // A group that hides its members: read with limits, which is never given as a complete read.
      if (v("List, count or application").startsWith("Groups whose members")) {
        expect(v("Last complete read")).toBe("");
        expect(v("State")).toMatch(/Members can be missing: .*\. Read with limits .* UTC\./);
        continue;
      }
      expect(v("Last complete read")).not.toBe("");
      expect(v("State")).toMatch(/Data of .*: the latest synchronization did not read it again/);
    }
    // Owners have a read of their own, which can be older than the one of the list.
    const owners = of("Applications and groups").find((v) =>
      v("List, count or application").startsWith("App registrations with one owner"),
    )!;
    expect(owners("Last complete read")).toBe(
      old.capabilities.directory_application_owners!.lastCompleteAt,
    );
    expect(of("Application credential").length).toBeGreaterThan(0);
    for (const v of of("Application credential"))
      expect(v("State")).toContain("Data may be out of date");
    for (const v of of("Applications with an expired credential"))
      expect(v("State")).toMatch(/^Expired at any time\. ./);
  });

  it("every row of a disconnected directory says so in the file (C-08)", async () => {
    const all = await repo.listGraphConnections(null);
    const alerts = await repo.listCredentialAlerts(null);
    const gone = all.find((c) => alerts.some((a) => a.connectionId === c.id))!;
    const report = show("identity", {
      listGraphConnections: () =>
        Promise.resolve(
          all.map((c) =>
            c.id === gone.id
              ? { ...c, status: "disabled", disconnectedAt: new Date().toISOString() }
              : c,
          ),
        ),
    });
    const s = await section("Application credentials");
    expect(s.getAllByText("Disconnected, no longer updated").length).toBeGreaterThan(0);
    const rows = values(report.csv()!);
    const own = rows.filter((v) => v("Directory") === gone.displayName);
    expect(new Set(own.map((v) => v("Record")))).toEqual(
      new Set(["List", "Application credential", "Applications with an expired credential"]),
    );
    for (const v of own) expect(v("State")).toMatch(/^Disconnected on .* no longer updated/);
    for (const v of rows.filter((x) => x("Directory") !== gone.displayName))
      expect(v("State")).not.toContain("Disconnected");
  });

  it("a directory connected again is listed once, from the newer read (C-07)", async () => {
    const [first] = await repo.listGraphConnections(null);
    const alerts = (await repo.listCredentialAlerts(null)).filter(
      (a) => a.connectionId === first!.id,
    );
    expect(alerts.length).toBeGreaterThan(0);
    const newer = { ...first!, id: "newer", displayName: "Connected again" };
    const older = { ...first!, status: "disabled", disconnectedAt: new Date().toISOString() };
    const both = {
      listGraphConnections: () => Promise.resolve([older, newer]),
      listCredentialAlerts: () =>
        Promise.resolve([...alerts, ...alerts.map((a) => ({ ...a, connectionId: "newer" }))]),
      expiredApplications: () => Promise.resolve(expiredRows([older, newer], "application", 2)),
    };
    const report = show("identity", both);
    const s = await section("Application credentials");
    expect(s.getByText(/the same directory was read again/)).toBeVisible();
    expect(s.queryByText("Disconnected, no longer updated")).toBeNull();
    const rows = values(report.csv()!);
    const of = (record: string) =>
      new Set(rows.filter((v) => v("Record") === record).map((v) => v("Directory")));
    expect(of("Application credential")).toEqual(new Set(["Connected again"]));
    expect(of("Applications with an expired credential")).toEqual(new Set(["Connected again"]));
    // The stored lists of both stay visible, with their own state.
    expect(of("List")).toEqual(new Set([first!.displayName, "Connected again"]));
    cleanup();
    show("executive", both);
    const line = await section("Application credentials (Microsoft Entra ID)");
    expect(line.queryByText(/disconnected connection/)).toBeNull();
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

  it("covers whole directories, also when an old link names an environment", async () => {
    const link = reportParamsSchema.parse({
      type: "identity",
      from: "2026-11-01",
      to: "2026-11-30",
      client: null,
      environment: "00000000-0000-4000-8000-000000000001",
    });
    show("identity", {}, link);
    expect(await screen.findByRole("heading", { name: "Lists per directory" })).toBeVisible();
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
    const lines = s.getAllByRole("listitem").map((l) => l.textContent);
    // One line per directory; numbers of two directories are never added up.
    expect(lines.filter((l) => /Northstar Entra ID:/.test(l!))).toHaveLength(1);
    expect(s.getAllByText(/by the dates Microsoft returned/).length).toBeGreaterThan(0);
  });

  it("Executive summary: unread is unknown, a failed read is named, no connection is no line", async () => {
    show("executive", {
      listGraphConnections: graphUnread,
      listCredentialAlerts: () => Promise.resolve([]),
    });
    const lines = (await section(LINE)).getAllByRole("listitem");
    expect(lines).toHaveLength((await repo.listGraphConnections(null)).length);
    for (const l of lines) expect(l).toHaveTextContent(/: Unknown/);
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
