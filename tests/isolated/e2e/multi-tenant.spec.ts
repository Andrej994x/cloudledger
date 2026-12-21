import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { admin } from "../../integration/helpers";
import { signIn } from "../../e2e/support/sign-in";
import { ORGANIZATIONS } from "../azure-fixtures";

/**
 * C1-B3 multi-tenant acceptance, browser part: every module page, direct URLs with another
 * organization's or client's identifiers, CSV exports and the invitation API, as six users of
 * three synthetic organizations. A page "leaks" when any distinguishable fixture value of an
 * organization or client the user may not see appears in its text or in an export.
 */
test.skip(process.env.CLOUDLEDGER_ISOLATED !== "1", "isolated fixture only");

interface StateUser {
  id: string;
  email: string;
  totp: { secret: string } | null;
}
const state = JSON.parse(readFileSync("/tmp/cloudledger-isolated-state.json", "utf8")) as {
  password: string;
  users: Record<string, StateUser>;
  orgs: { key: string; id: string; connections: { key: string; clientId: string }[] }[];
};

function markersOf(connectionKeys: string[]) {
  const out: string[] = [];
  for (const o of ORGANIZATIONS)
    for (const c of o.connections) {
      if (!connectionKeys.includes(c.key)) continue;
      out.push(c.client, `${c.key.toUpperCase()} connection`);
      for (const s of c.subscriptions)
        out.push(
          `${s.key.toUpperCase()} subscription`,
          `${s.key}-vm`,
          // C2–C6 Microsoft records (tests/isolated/azure-fixtures.ts).
          `${s.key.toUpperCase()} CPU alert`,
          `${s.key.toUpperCase()} require tags`,
          `${s.key}-keep`,
          `${s.key}-operator@example.test`,
          `${s.key}gone`,
        );
    }
  return out;
}
const conns = (org: string) =>
  ORGANIZATIONS.find((o) => o.key === org)!.connections.map((c) => c.key);
const ALL = ORGANIZATIONS.flatMap((o) => o.connections.map((c) => c.key));
const others = (allowed: string[]) => ALL.filter((k) => !allowed.includes(k));

// Report links need a period (the Reports page builds them the same way).
const TO = new Date().toISOString().slice(0, 10);
const FROM = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
const PERIOD = `from=${FROM}&to=${TO}`;

const SUBJECTS: { name: string; allowed: string[] }[] = [
  { name: "t1Owner", allowed: conns("t1") },
  { name: "t2Owner", allowed: conns("t2") },
  { name: "t3Owner", allowed: conns("t3") },
  { name: "t1Restricted", allowed: ["t1c1"] },
  { name: "t3Viewer", allowed: conns("t3") },
  { name: "t2Finance", allowed: conns("t2") },
];

const MODULES = [
  "/app",
  "/app/inventory",
  "/app/map",
  "/app/costs",
  "/app/budgets",
  "/app/security",
  "/app/recommendations",
  "/app/governance",
  "/app/changes",
  "/app/monitoring",
  "/app/actions",
  "/app/projects",
  "/app/clients",
  "/app/connections",
  "/app/reports",
  "/app/notifications",
  "/app/audit",
  "/app/settings",
  // C2–C6 tabs of the same modules.
  "/app/changes?tab=azure",
  "/app/changes?tab=activity",
  "/app/security?tab=plans",
  "/app/security?tab=access",
  "/app/governance?tab=policy",
  "/app/governance?tab=locks",
  "/app/monitoring?tab=alerts",
  "/app/monitoring?tab=backup",
  "/app/monitoring?tab=updates",
  "/app/monitoring?tab=maintenance",
];

async function pageText(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    body.querySelectorAll("script,style,noscript").forEach((n) => n.remove());
    return body.textContent ?? "";
  });
}

function leaks(text: string, forbidden: string[]) {
  const lower = text.toLowerCase();
  return forbidden.filter((m) => lower.includes(m.toLowerCase()));
}

async function signInAs(page: Page, name: string) {
  const u = state.users[name]!;
  await signIn(page, {
    email: u.email,
    password: state.password,
    totpSecret: u.totp?.secret ?? null,
  });
}

for (const subject of SUBJECTS) {
  test(`${subject.name}: all ${MODULES.length} module pages and tabs show only permitted organizations and clients`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await signInAs(page, subject.name);
    const forbidden = markersOf(others(subject.allowed));
    const found: Record<string, string[]> = {};
    for (const route of MODULES) {
      await page.goto(route);
      const l = leaks(await pageText(page), forbidden);
      if (l.length) found[route] = l;
    }
    // Positive control: the user's own data is rendered.
    await page.goto("/app/inventory");
    const own = markersOf(subject.allowed).filter((m) => m.endsWith("-vm"));
    expect(leaks(await pageText(page), own).length).toBeGreaterThan(0);
    // C2–C6 positive controls: Microsoft records of the user's own estate are rendered.
    if (subject.name !== "t2Finance") {
      await page.goto("/app/monitoring?tab=alerts");
      const alerts = markersOf(subject.allowed).filter((m) => m.endsWith("CPU alert"));
      expect(leaks(await pageText(page), alerts).length).toBeGreaterThan(0);
      await page.goto("/app/changes?tab=azure");
      const changes = markersOf(subject.allowed).filter((m) => m.endsWith("@example.test"));
      expect(leaks(await pageText(page), changes).length).toBeGreaterThan(0);
    }
    await page.goto("/app/governance?tab=policy");
    const policy = markersOf(subject.allowed).filter((m) => m.endsWith("require tags"));
    expect(leaks(await pageText(page), policy).length).toBeGreaterThan(0);
    expect(found).toEqual({});
  });
}

test("direct URLs with another organization's and client's identifiers show nothing of them", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const t1 = state.orgs.find((o) => o.key === "t1")!;
  const alpha = t1.connections.find((c) => c.key === "t1c1")!.clientId;
  const beta = t1.connections.find((c) => c.key === "t1c2")!.clientId;
  const res = await admin()
    .from("resources")
    .select("id, name, client_id")
    .eq("organization_id", t1.id);
  const alphaRes = res.data!.find((r) => r.client_id === alpha)!.id;
  const betaRes = res.data!.find((r) => r.client_id === beta)!.id;
  const urls = (client: string, resource: string) => [
    `/app/clients/${client}`,
    `/app/inventory/${resource}`,
    `/app/map?client=${client}&focus=${resource}`,
    `/app/reports/view?type=client_infrastructure&client=${client}&${PERIOD}`,
    `/app/reports/view?type=monthly_cost&client=${client}&${PERIOD}`,
    `/app/inventory?q=t1s`,
  ];
  const found: Record<string, string[]> = {};
  const outcomes: Record<string, string> = {};
  await signInAs(page, "t2Owner");
  for (const url of urls(alpha, alphaRes)) {
    await page.goto(url);
    const text = await pageText(page);
    outcomes[`t2Owner ${url}`] = /not valid|not found|not accessible|no access/i.test(text)
      ? "refused"
      : `rendered: ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 300)}`;
    const l = leaks(text, markersOf(conns("t1")));
    if (l.length) found[`t2Owner ${url}`] = l;
  }
  await page.context().clearCookies();
  await signInAs(page, "t1Restricted");
  for (const url of urls(beta, betaRes)) {
    await page.goto(url);
    const text = await pageText(page);
    outcomes[`t1Restricted ${url}`] = /not valid|not found|not accessible|no access/i.test(text)
      ? "refused"
      : `rendered: ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 300)}`;
    const l = leaks(text, markersOf(["t1c2"]));
    if (l.length) found[`t1Restricted ${url}`] = l;
  }
  test.info().annotations.push({ type: "outcomes", description: JSON.stringify(outcomes) });
  expect(found).toEqual({});
  // MT-F4: report links with another organization's or a non-permitted client are refused,
  // like every other identifier, instead of rendering an empty report.
  const reportOutcomes = Object.entries(outcomes).filter(([k]) => k.includes("/app/reports/"));
  expect(reportOutcomes.length).toBe(4);
  for (const [k, v] of reportOutcomes) expect(v, k).toBe("refused");
});

test("MT-F4: an unknown and a foreign client identifier are refused identically", async ({
  page,
}) => {
  await signInAs(page, "t2Owner");
  const alpha = state.orgs.find((o) => o.key === "t1")!.connections[0]!.clientId;
  const texts: string[] = [];
  for (const client of [alpha, "00000000-0000-4000-8000-000000000000"]) {
    await page.goto(`/app/reports/view?type=monthly_cost&client=${client}&${PERIOD}`);
    await expect(page.getByText("This report link is not valid")).toBeVisible();
    texts.push((await page.locator("main").innerText()).replace(/\s+/g, " "));
  }
  expect(texts[0]).toBe(texts[1]);
  await expect(page.getByRole("button", { name: /Download CSV/ })).toHaveCount(0);
});

async function csv(page: Page, url: string, button: RegExp) {
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => {});
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: button }).first().click({ timeout: 30_000 });
  const file = await (await pending).path();
  return readFileSync(file, "utf8");
}

test("CSV exports contain only the user's own organization and clients", async ({ page }) => {
  test.setTimeout(240_000);
  const found: Record<string, string[]> = {};
  const alpha = state.orgs.find((o) => o.key === "t1")!.connections[0]!.clientId;
  for (const [name, allowed, scope] of [
    ["t2Owner", conns("t2"), ""],
    // A client-restricted user exports reports of their client (All clients: MT-F3 below).
    ["t1Restricted", ["t1c1"], `&client=${alpha}`],
  ] as const) {
    await page.context().clearCookies();
    await signInAs(page, name);
    for (const [url, button] of [
      ["/app/inventory", /Export CSV/],
      ["/app/recommendations", /Export CSV/],
      ["/app/security", /Export CSV/],
      // C2–C6 exports.
      ["/app/changes?tab=azure", /Export CSV/],
      ["/app/monitoring?tab=alerts", /Export CSV/],
      ["/app/governance?tab=policy", /Export CSV/],
      ["/app/monitoring?tab=backup", /Export CSV/],
      [`/app/reports/view?type=client_infrastructure&${PERIOD}${scope}`, /Download CSV/],
      [`/app/reports/view?type=monthly_cost&${PERIOD}${scope}`, /Download CSV/],
      [`/app/reports/view?type=executive&${PERIOD}${scope}`, /Download CSV/],
    ] as const) {
      const text = await csv(page, url, button);
      const l = leaks(text, markersOf(others([...allowed])));
      if (l.length) found[`${name} ${url}`] = l;
      if (url === "/app/inventory")
        expect(leaks(text, markersOf([...allowed])).length).toBeGreaterThan(0);
    }
  }
  expect(found).toEqual({});
});

// MT-F3: a client-restricted user's "All clients" report covers only their clients; the
// request is recorded once per such client and can be downloaded and printed.
test("MT-F3: a client-restricted user can download and print an All clients report", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const t1 = state.orgs.find((o) => o.key === "t1")!;
  const user = state.users.t1Restricted!;
  const reports = () =>
    admin()
      .from("reports")
      .select("client_id, format")
      .eq("organization_id", t1.id)
      .eq("generated_by", user.id)
      .eq("report_type", "client_infrastructure");
  const before = (await reports()).data!.length;
  await signInAs(page, "t1Restricted");
  const text = await csv(
    page,
    `/app/reports/view?type=client_infrastructure&${PERIOD}`,
    /Download CSV/,
  );
  expect(leaks(text, markersOf(others(["t1c1"])))).toEqual([]);
  expect(leaks(text, markersOf(["t1c1"])).length).toBeGreaterThan(0);
  await page.evaluate(() => (window.print = () => {}));
  await page.getByRole("button", { name: /Print or save as PDF/ }).click();
  await expect(page.getByText(/Recording this one failed/)).toHaveCount(0);
  const alpha = t1.connections.find((c) => c.key === "t1c1")!.clientId;
  // One record per permitted client (one here), never an organization-wide record.
  await expect.poll(async () => (await reports()).data!.length).toBe(before + 2);
  const all = (await reports()).data!;
  expect(all.every((r) => r.client_id === alpha)).toBe(true);
  expect(all.filter((r) => r.format === "pdf").length).toBeGreaterThan(0);
});

test("the invitation API refuses another organization's identifier", async ({ page }) => {
  await signInAs(page, "t2Owner");
  const t1 = state.orgs.find((o) => o.key === "t1")!;
  const res = await page.request.post("/api/invitations", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      organizationId: t1.id,
      email: "cross-tenant@cloudledger.test",
      role: "owner",
      clientAccess: "all",
      clientIds: [],
    },
  });
  expect(res.status()).toBeGreaterThanOrEqual(400);
  const rows = await admin()
    .from("organization_invitations")
    .select("id")
    .eq("organization_id", t1.id);
  expect(rows.data).toEqual([]);
});

// C2–C6 final acceptance: the latest Clients, Map, Projects, Audit Log, Notifications and
// forecast export changes, as the T1 owner (allowed: T1 only).
test("C2–C6: client summaries, map badges, project scope, audit filter, alert notification link", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signInAs(page, "t1Owner");
  const t1 = state.orgs.find((o) => o.key === "t1")!;
  const alpha = t1.connections[0]!.clientId;
  const forbidden = markersOf(others(conns("t1")));

  // Clients: Microsoft forecast (own currency, apart from actual spend) and record summary.
  await page.goto(`/app/clients/${alpha}`);
  await expect(page.getByTestId("client-forecast")).toContainText("Forecast, rest of month", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("client-forecast")).toContainText("€");
  await expect(page.getByTestId("client-forecast")).toContainText("Separate from actual cost");
  const summary = page.getByTestId("client-microsoft-summary");
  await expect(summary).toContainText("Role assignments", { timeout: 30_000 });
  await expect(summary).toContainText("Azure Monitor alerts fired");
  await expect(summary).not.toContainText("Not available");
  expect(leaks(await pageText(page), forbidden)).toEqual([]);

  // Infrastructure Map: the fired alert on the client's VM is a badge on its node.
  await page.goto(`/app/map?client=${alpha}`);
  await expect(page.getByTestId("map-facts").first()).toBeAttached({ timeout: 30_000 });
  await expect(page.getByTestId("map-facts").first()).toContainText("Azure Monitor alert fired");
  expect(leaks(await pageText(page), forbidden)).toEqual([]);

  // Costs: Microsoft's forecast exports the client's own currency only.
  await page.goto(`/app/costs`);
  const card = page.locator("div", {
    has: page.getByText("Forecast (Microsoft)", { exact: true }),
  });
  const pending = page.waitForEvent("download");
  await card
    .getByRole("button", { name: /Export CSV/ })
    .last()
    .click({ timeout: 30_000 });
  const forecastCsv = readFileSync(await (await pending).path(), "utf8");
  expect(forecastCsv).toContain("Microsoft Cost Management forecast");
  expect(leaks(forecastCsv, forbidden)).toEqual([]);

  // Projects & Environments: an environment's Microsoft records open in the narrowed scope.
  await page.goto("/app/projects");
  const menu = page.getByRole("button", { name: /^Microsoft records in / }).first();
  await menu.click({ timeout: 30_000 });
  await page.getByRole("menuitem", { name: "Azure Monitor alerts" }).click();
  await expect(page).toHaveURL(/\/app\/monitoring\?tab=alerts/);
  await expect(page.getByTestId("scope-notice").first()).toContainText("selected scope", {
    timeout: 30_000,
  });
  // Back to the whole organization for the rest of the test.
  await page.evaluate(() => window.localStorage.clear());

  // Audit Log: the alert workflow change (MT-E) is listed and filterable.
  await page.goto("/app/audit");
  await page.getByRole("combobox", { name: "Action" }).click();
  await page.getByRole("option", { name: "monitor_alert.status_changed" }).click();
  await expect(page.getByText("monitor_alert.status_changed").first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator("table")).toContainText("monitor_alert.status_changed");

  // Notifications: the Sev1 alert notification links to Monitoring › Alerts.
  await page.goto("/app/notifications");
  const link = page.getByRole("link", { name: /Azure Monitor alert fired: T1S1 CPU alert/ });
  await link.first().click({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/app\/monitoring\?tab=alerts/);
  await expect(page.getByRole("tab", { name: /alerts/i, selected: true })).toBeVisible();
  await expect(page.getByText("T1S1 CPU alert").first()).toBeVisible({ timeout: 30_000 });
});
