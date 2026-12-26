import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "../../e2e/support/sign-in";
import { admin } from "../../integration/helpers";
import { marker, TENANTS, tenantId, USERS, wrongName, type TenantKey } from "../graph-tenants";

/**
 * Microsoft Graph Core in the browser, per user of three organizations: every screen that shows
 * directory data, with the identifiers of others in the address, and a connection attempt that
 * cannot reach Microsoft. Run after tests/isolated/graph.acceptance.test.ts, which seeds it.
 */
test.skip(process.env.CLOUDLEDGER_ISOLATED !== "1", "isolated fixture only");

interface Conn {
  client: string;
  tenant: TenantKey;
  clientId: string;
  connectionId: string;
}
const state = JSON.parse(
  process.env.CLOUDLEDGER_ISOLATED === "1"
    ? readFileSync("/tmp/cloudledger-isolated-graph-state.json", "utf8")
    : '{"users":{},"connections":[]}',
) as {
  password: string;
  users: Record<string, { email: string; totp: { secret: string } | null }>;
  connections: Conn[];
};
const conn = (client: string, tenant: TenantKey) =>
  state.connections.find((c) => c.client === client && c.tenant === tenant)!;

/** Which directories each user may see; Finance and Viewer have no `identity.view`. */
const SUBJECTS: { name: string; tenants: TenantKey[] }[] = [
  { name: "t1Owner", tenants: ["a1", "a2"] },
  { name: "t1Restricted", tenants: ["a1"] },
  { name: "t2Owner", tenants: ["a1", "b1", "b2"] },
  { name: "t2Analyst", tenants: ["a1", "b1", "b2"] },
  { name: "t3Owner", tenants: ["c1"] },
  { name: "t2Finance", tenants: [] },
  { name: "t3Viewer", tenants: [] },
];
/** Connections of the clients a user can see: client keys start with their organization. */
const ownConnections = (name: string, tenants: readonly TenantKey[]) =>
  state.connections.filter(
    (c) =>
      c.client.startsWith(name.slice(0, 2)) &&
      tenants.includes(c.tenant) &&
      (name !== "t1Restricted" || c.client === "t1c1"),
  );
const TO = new Date().toISOString().slice(0, 10);
const FROM = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
const PAGES = [
  "/app/identity",
  "/app/identity?tab=users",
  "/app/identity?tab=groups",
  "/app/identity?tab=applications",
  "/app/identity?tab=applications&view=enterprise",
  "/app/security?tab=access",
  "/app/connections",
  "/app/clients",
  "/app/actions",
  "/app/notifications",
  "/app/audit",
  "/app",
  `/app/reports/view?type=identity&from=${FROM}&to=${TO}`,
  `/app/reports/view?type=executive&from=${FROM}&to=${TO}`,
];

async function pageText(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    body.querySelectorAll("script,style,noscript").forEach((n) => n.remove());
    return body.textContent ?? "";
  });
}
const enter = (page: Page, name: string) =>
  signIn(page, {
    email: state.users[name]!.email,
    password: state.password,
    totpSecret: state.users[name]!.totp?.secret ?? null,
  });

/**
 * Directory content of tenants the user may not see. A connection's own display name
 * ("DIR-A2 directory") is configuration, visible to every member of its client.
 */
const contentOf = (t: TenantKey) => [
  `${marker(t)} Person`,
  `${marker(t)} Group`,
  `${marker(t)} Portal`,
  `${marker(t)} Quiet`,
  `${marker(t)} Deployment`,
  `@${t}.example`,
];

for (const s of SUBJECTS) {
  test(`${s.name}: ${PAGES.length} pages show only permitted directories`, async ({ page }) => {
    test.setTimeout(200_000);
    await enter(page, s.name);
    const forbidden = TENANTS.filter((t) => !s.tenants.includes(t)).flatMap(contentOf);
    const found: Record<string, string[]> = {};
    const seen = new Set<string>();
    for (const url of PAGES) {
      await page.goto(url);
      const text = await pageText(page);
      const l = forbidden.filter((m) => text.includes(m));
      if (l.length) found[url] = l;
      for (const t of s.tenants) if (contentOf(t).some((m) => text.includes(m))) seen.add(t);
    }
    expect(found).toEqual({});
    expect(seen.size > 0).toBe(s.tenants.length > 0);
    // One chosen directory shows its own people only, also when others are permitted as well.
    for (const c of ownConnections(s.name, s.tenants)) {
      await page.goto(`/app/identity?tab=users&connection=${c.connectionId}`);
      await expect(page.getByText(`${marker(c.tenant)} Person`).first()).toBeVisible();
      const text = await pageText(page);
      for (const t of TENANTS.filter((x) => x !== c.tenant))
        expect(text, `${c.tenant} shows ${t}`).not.toContain(`${marker(t)} Person`);
    }
    await page.goto("/app/identity");
    if (s.tenants.length === 0)
      await expect(page.getByText("Your role does not include Identity")).toBeVisible();
    else {
      const own = state.connections.find((c) => s.tenants.includes(c.tenant))!;
      const card =
        s.name === "t3Owner"
          ? page.getByTestId(`tenant-${conn("t3c1", "c1").connectionId}`)
          : page.getByTestId(/^tenant-/).first();
      expect(own).toBeTruthy();
      await expect(card.getByTestId("list-user")).toContainText(String(USERS));
    }
  });
}

test("another organization's or client's connection in the address opens nothing of it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await enter(page, "t1Restricted");
  const hidden = conn("t1c2", "a2");
  for (const url of [
    `/app/identity?tab=users&connection=${hidden.connectionId}`,
    `/app/identity?tab=applications&connection=${conn("t2c1", "b1").connectionId}&q=DIR`,
    `/app/connections?connection=${hidden.connectionId}`,
    `/app/clients/${hidden.clientId}`,
    `/app/reports/view?type=identity&client=${hidden.clientId}&from=${FROM}&to=${TO}`,
  ]) {
    await page.goto(url);
    const text = await pageText(page);
    for (const m of [...contentOf("a2"), ...contentOf("b1"), marker("a2"), tenantId("a2")])
      expect(text, url).not.toContain(m);
  }
});

test("role assignments show the name of their own tenant and never the same id of another", async ({
  page,
}) => {
  await enter(page, "t1Owner");
  await page.goto("/app/security?tab=access");
  await expect(page.getByTestId("principal-name").first()).toBeVisible();
  const text = await pageText(page);
  expect(text).toContain(`${marker("a1")} Deployment`);
  for (const t of TENANTS) expect(text).not.toContain(wrongName(t));
});

test("a refused list is explained, and its older data keeps the date", async ({ page }) => {
  await enter(page, "t3Owner");
  await page.goto("/app/identity");
  const row = page.getByTestId("list-group");
  await expect(row).toContainText("Group.ReadBasic.All");
  await expect(row).toContainText(/data of|as of|Showing/i);
});

test("connecting without a way to Microsoft stores nothing", async ({ page }) => {
  test.setTimeout(120_000);
  const before = await admin()
    .from("cloud_connections")
    .select("id", { count: "exact", head: true });
  await enter(page, "t3Owner");
  await page.goto("/app/connections/new");
  await page.getByLabel("Client", { exact: true }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("radio", { name: /^A Microsoft Entra directory/ }).check();
  // Offered when Azure names directories of this client; any tenant ID can be entered.
  const another = page.getByRole("radio", { name: /^Another directory/ });
  const next = page.getByRole("link", { name: "Continue" });
  await another.or(next).first().waitFor();
  if (await another.isVisible()) await another.check();
  await next.click();
  await page.getByRole("button", { name: /^Continue/ }).click();
  await page.getByRole("button", { name: /^Enter credentials/ }).click();
  await page.getByLabel("Connection name").fill("Unreachable");
  await page.getByLabel("Directory (tenant) ID").fill("d1d1d1d1-0000-4000-8000-d1d1d1d1d1d1");
  await page.getByLabel("Application (client) ID").fill("d1d1d1d1-0000-4000-8000-d1ffffffffff");
  await page.getByLabel("Client secret value").fill("TEST_ONLY_unreachable");
  await page.getByLabel(/whole tenant may be read/).check();
  await page.getByRole("button", { name: /^Continue to review/ }).click();
  await page.getByRole("button", { name: "Connect and start the first read" }).click();
  // The client's Azure tenant differs from this one, so that is confirmed first.
  await page.getByRole("button", { name: "Confirm and connect" }).click();
  await expect(page.getByRole("alert").first()).toContainText(
    /could not|not be reached|try again/i,
    {
      timeout: 60_000,
    },
  );
  const after = await admin()
    .from("cloud_connections")
    .select("id", { count: "exact", head: true });
  expect(after.count).toBe(before.count);
});

test("one new application: without a way to Microsoft nothing is stored for either", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const count = async () =>
    (await admin().from("cloud_connections").select("id", { count: "exact", head: true })).count;
  const before = await count();
  await enter(page, "t3Owner");
  await page.goto("/app/connections/new?type=shared");
  await expect(page.getByText("One identity for both")).toBeVisible();
  await page.getByRole("radio", { name: /A new application/ }).check();
  await page.getByRole("button", { name: /^Continue/ }).click();
  await page.getByRole("button", { name: /^Continue/ }).click();
  await page.getByLabel("Client", { exact: true }).click();
  await page.getByRole("option").first().click();
  await page.getByLabel("Connection name").fill("Unreachable");
  await page.getByLabel("Directory (tenant) ID").fill("d1d1d1d1-0000-4000-8000-d1d1d1d1d1d1");
  await page.getByLabel("Application (client) ID").fill("d1d1d1d1-0000-4000-8000-d1eeeeeeeeee");
  await page.getByLabel("Client secret value").fill("TEST_ONLY_unreachable");
  await page.getByLabel(/whole tenant may be read/).check();
  await page.getByLabel(/One secret will open both/).check();
  await page.getByRole("button", { name: "Check and connect" }).click();
  await page.getByRole("button", { name: "Confirm and connect" }).click();
  // Each service answers for itself: a temporary problem, not a missing permission.
  for (const service of ["azure", "graph"])
    await expect(page.getByTestId(`access-${service}`)).toContainText("Temporary problem", {
      timeout: 60_000,
    });
  expect(await count()).toBe(before);
  expect(await page.content()).not.toContain("TEST_ONLY_unreachable");
});

for (const width of [1280, 375]) {
  test(`a shared application at ${width}px: identity, consequences and guide`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 800 });
    await enter(page, "t2Owner");
    const c = conn("t2c2", "b2");
    await page.goto(`/app/connections?connection=${c.connectionId}`);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByTestId("access-graph")).toContainText("Read completely");
    await expect(sheet.getByRole("region", { name: "App Registration" })).toContainText(
      /One App Registration, also used by .*separate; the identity is not/,
    );
    await sheet.getByRole("button", { name: "Disconnect Microsoft Graph" }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("Azure continues with the same application");
    await expect(ask).toContainText("Do not delete the application or its secret");
    await ask.getByRole("button", { name: "Cancel" }).click();

    await page.goto("/app/connections/new?type=shared");
    await page.getByRole("radio", { name: /A new application/ }).check();
    await page.getByRole("button", { name: /^Continue/ }).click();
    await page.getByRole("button", { name: "View guide" }).click();
    const guide = page.getByRole("dialog");
    await expect(guide.getByRole("heading", { name: /3\. Azure: assign the role/ })).toBeVisible();
    // Reachable to its end, and nothing is wider than the screen.
    await guide.getByRole("heading", { name: "Taking the access back" }).scrollIntoViewIfNeeded();
    await expect(guide.getByRole("link", { name: /Revoke consent/ })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "View guide" })).toBeFocused();
  });
}
