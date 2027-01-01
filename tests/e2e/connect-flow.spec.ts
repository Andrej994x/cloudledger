import { expect, test, type Page } from "@playwright/test";
import { probe } from "./responsive/probe";
import { answerConnect, azureCheck, graphCheck, graphPermissions } from "./support/microsoft";
import {
  auditEvents,
  createConnectionWithCapabilities,
  createOrganizationClient,
  createOrganizationMember,
  createTwoDirectories,
  createUserWithOrganization,
  createWaitingSubscriptions,
  subscriptionDecisions,
  syncJobs,
} from "./support/users";
import { storePlaceholderSecret } from "./support/sessions";
import { signIn } from "./support/sign-in";

/**
 * Connecting in three steps (owner requests 2026-12-26), in the browser against the disposable
 * stack. Nothing is sent to Microsoft: a test ends before the check, or `answerConnect` answers
 * for it and stores what the server would store. Everything after that is the real product.
 */

const NAMES = ["Production, Western Europe", "Sandbox", "Shared services"];

async function overflow(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}
async function setUp(label: string) {
  const owner = await createUserWithOrganization(label);
  const [alpha, beta] = await Promise.all([
    createOrganizationClient(owner.organizationId, "Alpha Retail"),
    createOrganizationClient(owner.organizationId, "Beta Logistics"),
  ]);
  const connection = await createConnectionWithCapabilities(
    owner.organizationId,
    alpha,
    "Alpha Azure",
    {},
    { new_subscriptions: "ask", status: "pending" },
  );
  await createWaitingSubscriptions(owner.organizationId, alpha, connection, NAMES);
  return { owner, alpha, beta, connection };
}

const APP = "00000000-0000-4000-8000-0000000000e1";
const SECRET = "E2E_ONLY_not_a_secret";
const step = (page: Page, n: number) =>
  page.getByRole("heading", { level: 2, name: new RegExp(`^Step ${n} of 3`) });
const choose = (page: Page, name: RegExp) => page.getByRole("radio", { name }).check();
const next = (page: Page) => page.getByRole("button", { name: "Continue" }).click();

test("Setup asks only what the client still needs", async ({ page }) => {
  test.setTimeout(120_000);
  const { owner, alpha } = await setUp("connect-start");
  await signIn(page, owner);

  // All clients: one is chosen here and becomes the client in the header. None is preselected.
  await page.goto("/app/connections/new");
  await expect(page.getByRole("heading", { name: "Choose a client" })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await page.locator("main").getByRole("button", { name: "Beta Logistics" }).click();
  await expect(page.getByTestId("chosen-client")).toContainText("Beta Logistics");
  await expect(page.getByRole("combobox", { name: /Select client scope/ }).first()).toContainText(
    "Beta Logistics",
  );

  // A client without a connection: both, with one application or two.
  await choose(page, /^Azure \+ Entra ID/);
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await choose(page, /^One App Registration/);
  await next(page);
  await expect(step(page, 2)).toBeFocused();
  await expect(page.getByRole("region", { name: "Azure + Entra ID" })).toBeVisible();
  await expect(page.getByText("User.ReadBasic.All")).toBeVisible();
  await expect(page.getByText("Reader", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("radio", { name: /^Azure \+ Entra ID/ })).toBeChecked();
  await choose(page, /^Two App Registrations/);
  await next(page);
  for (const name of ["Azure", "Microsoft Entra ID"])
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();

  // A client with Azure: only the directory is added, with the stored secret or a new one.
  await page.goto(`/app/connections/new?client=${alpha}&see=both`);
  await expect(page.getByTestId("client-has")).toContainText("Alpha Azure (Azure)");
  await expect(page.getByText(/Only Microsoft Entra ID is added/)).toBeVisible();
});

test("a direct link of a client opens its form; another client in the header starts over", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { owner, beta } = await setUp("connect-direct");
  await signIn(page, owner);
  await page.goto(`/app/clients/${beta}`);
  await page.locator("main").getByRole("link", { name: "Add connection" }).first().click();
  // The client comes with the link: it is not asked for again.
  await expect(page.getByTestId("chosen-client")).toContainText("Beta Logistics");
  await choose(page, /^Microsoft Entra ID/);
  await next(page);
  await page.getByLabel("Tenant ID").fill(APP);
  await page.getByLabel("Client secret").fill(SECRET);

  await page
    .getByRole("combobox", { name: /Select client scope/ })
    .filter({ visible: true })
    .first()
    .click();
  await page.getByRole("option", { name: /Alpha Retail/ }).click();
  await expect(page.getByTestId("chosen-client")).toContainText("Alpha Retail");
  await expect(step(page, 1)).toBeAttached();
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.getByLabel("Client secret")).toHaveCount(0);
  expect(await page.content()).not.toContain(SECRET);
});

for (const width of [1440, 390]) {
  test(`from an empty organization to the first sync at ${width}px`, async ({ page }) => {
    test.setTimeout(150_000);
    const owner = await createUserWithOrganization(`first-sync-${width}`);
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, owner);

    // One action on the empty page; the missing client is created on the way.
    await page.goto("/app/connections");
    await expect(page.getByText("No connections yet")).toBeVisible();
    await expect(page.getByRole("link", { name: "Add connection" })).toHaveCount(1);
    await page.getByRole("link", { name: "Add connection" }).click();
    await page.getByRole("button", { name: "New client" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill("Gamma Foods");
    await dialog.getByRole("button", { name: "Create client", exact: true }).click();
    await expect(page.getByTestId("chosen-client")).toContainText("Gamma Foods");

    await choose(page, /^Azure \+ Entra ID/);
    await choose(page, /^One App Registration/);
    await next(page);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    const ids = { azure: "", graph: "" };
    const sent = await answerConnect(page, async (values) => {
      const more = {
        status: "pending",
        external_tenant_id: values.tenantId as string,
        new_subscriptions: "ask",
      } as const;
      const client = values.clientId as string;
      const add = (name: string, checks: Record<string, unknown>, extra: object = {}) =>
        createConnectionWithCapabilities(owner.organizationId, client, name, checks, {
          ...more,
          ...extra,
        });
      ids.azure = await add("Gamma Foods", azureCheck());
      ids.graph = await add("Gamma Foods (Microsoft Graph)", graphCheck(), {
        provider: "microsoft_graph",
      });
      await createWaitingSubscriptions(owner.organizationId, client, ids.azure, NAMES, {
        tenant_id: values.tenantId as string,
      });
      await Promise.all(Object.values(ids).map(storePlaceholderSecret));
      const connected = { connected: true, syncQueued: false };
      return {
        ok: true,
        azure: {
          ...connected,
          connectionId: ids.azure,
          subscriptions: NAMES.length,
          next: "choose",
          capabilities: azureCheck(),
        },
        graph: {
          ...connected,
          connectionId: ids.graph,
          sources: graphCheck(),
          permissions: graphPermissions(),
        },
      };
    });
    // Nothing is sent before the fields and both confirmations are complete.
    const verify = page.getByRole("button", { name: "Verify & connect" });
    await page.getByLabel("Tenant ID").fill(APP);
    await page.getByLabel("Client ID").fill(APP);
    await page.getByLabel("Client secret").fill(SECRET);
    await verify.click();
    await expect(page.locator("[aria-invalid=true]").first()).toBeVisible();
    expect(sent).toHaveLength(0);
    await page.getByRole("checkbox", { name: /may read this directory/ }).check();
    await page.getByRole("checkbox", { name: /share one secret/ }).check();
    await verify.click();

    // Access is confirmed and stored; nothing is queued before the last action.
    await expect(step(page, 3)).toBeFocused();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ startSync: false });
    expect(await page.content()).not.toContain(SECRET);
    expect([...(await syncJobs(ids.azure)), ...(await syncJobs(ids.graph))]).toEqual([]);
    await page.getByRole("checkbox", { name: "Sandbox", exact: true }).check();
    await expect(page.getByTestId("review-summary")).toContainText(
      "1 subscription, 2 not monitored",
    );
    await expect(page.getByTestId("review-summary")).toContainText("Require approval");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const { problems } = await probe(page, width < 768);
    expect(problems.filter((p) => ["squeezed", "clipped", "offscreen"].includes(p.kind))).toEqual(
      [],
    );
    await page.getByRole("button", { name: "Save & Sync" }).click();

    await expect(page).toHaveURL(/\/app\/connections$/);
    for (const row of [`azure-connection-${ids.azure}`, `graph-connection-${ids.graph}`])
      await expect(page.getByTestId(row).getByTestId("sync-activity")).toHaveText(
        "Waiting to start",
      );
    await expect(page.locator("main")).not.toContainText("Asking Azure");
    expect(await syncJobs(ids.azure)).toEqual(["full, initial, queued"]);
    expect(await syncJobs(ids.graph)).toEqual(["identity, initial, queued"]);
    expect(await subscriptionDecisions(ids.azure)).toEqual([
      "Production, Western Europe: person, not read",
      "Sandbox: person, read",
      "Shared services: person, not read",
    ]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}

for (const width of [1280, 768, 375]) {
  test(`subscriptions are chosen before the first synchronization at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { owner, alpha, connection } = await setUp(`choice-${width}`);
    await page.setViewportSize({ width, height: 800 });
    await signIn(page, owner);

    await page.goto(`/app/connections/new?client=${alpha}&see=both`);
    await expect(page.getByTestId("client-has")).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await page.goto("/app/connections");
    await expect(page.getByTestId("subscription-notice")).toHaveText(
      "3 subscriptions found. Choose what to monitor.",
    );
    await expect(page.getByRole("button", { name: /^Sync now/ })).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Choose subscriptions" }).click();

    const sheet = page.getByRole("dialog");
    for (const name of NAMES)
      await expect(sheet.getByRole("checkbox", { name, exact: true })).not.toBeChecked();
    // With the keyboard: the checkbox, then the button that saves without starting anything.
    await sheet.getByRole("checkbox", { name: "Sandbox", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(sheet.getByText("1 of 3 selected").first()).toBeVisible();
    await sheet.getByRole("button", { name: "Save only" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("1 subscription monitored")).toBeVisible();
    await expect
      .poll(() => subscriptionDecisions(connection))
      .toEqual([
        "Production, Western Europe: person, not read",
        "Sandbox: person, read",
        "Shared services: person, not read",
      ]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // Subscriptions found later: what is chosen is stored and still shown after a reload.
    await sheet.getByRole("radio", { name: /^Monitor automatically/ }).check();
    await sheet.getByRole("button", { name: /^Save/ }).first().click();
    await expect
      .poll(
        async () =>
          (await auditEvents(owner.organizationId, "connection.subscriptions_chosen")).length,
      )
      .toBe(2);
    await page.goto(`/app/connections?connection=${connection}`);
    await sheet.getByRole("tab", { name: /^Subscriptions/ }).click();
    await expect(sheet.getByRole("radio", { name: /^Monitor automatically/ })).toBeChecked();
    await expect(sheet.getByRole("checkbox", { name: "Sandbox" })).toBeChecked();
  });
}

test("a viewer sees what waits and cannot choose; a member of another client sees nothing", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { owner, alpha, beta, connection } = await setUp("choice-roles");
  const [viewer, other] = await Promise.all([
    createOrganizationMember(owner.organizationId, "choice-viewer", "viewer"),
    createOrganizationMember(owner.organizationId, "choice-other", "admin", [beta]),
  ]);
  const page = await (await browser.newContext()).newPage();
  await signIn(page, viewer);
  await page.goto(`/app/connections?connection=${connection}`);
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("tab", { name: /^Subscriptions/ }).click();
  await expect(sheet.getByText("Sandbox")).toBeVisible();
  await expect(sheet.getByRole("checkbox")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: /Save|Look for/ })).toHaveCount(0);
  await page.goto("/app/connections/new");
  await expect(page.getByText("You cannot connect tenants")).toBeVisible();
  await page.context().close();

  const second = await (await browser.newContext()).newPage();
  await signIn(second, other);
  await second.goto(`/app/connections?connection=${connection}`);
  await expect(second.locator("main h1").first()).toBeVisible();
  await expect(second.getByText("Alpha")).toHaveCount(0);
  await second.goto("/app/connections/new");
  await expect(second.getByRole("heading", { name: "Choose a client" })).toBeVisible();
  await expect(second.locator("main li button")).toHaveText(["Beta Logistics"]);
  // A client the reader cannot see is neither used nor named by a link.
  await second.goto(`/app/connections/new?client=${alpha}&see=azure&direct=1`);
  await expect(second.getByRole("heading", { name: "Choose a client" })).toBeVisible();
  await expect(second.locator("main")).not.toContainText("Alpha");
  await second.context().close();
});

for (const width of [1280, 768, 375]) {
  test(`one client with two directories at ${width}px: each tenant with its own services`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const owner = await createUserWithOrganization(`tenants-${width}`);
    const alpha = await createOrganizationClient(owner.organizationId, "Alpha Retail");
    const ids = await createTwoDirectories(owner.organizationId, alpha, ["directory_groups"]);
    await page.setViewportSize({ width, height: 800 });
    await signIn(page, owner);
    await page.goto("/app/connections");

    const staff = page.getByTestId(`tenant-${ids.staff}`);
    const azure = staff.getByRole("region", { name: /^Azure Infrastructure of/ });
    await expect(azure.getByTestId("connection-status")).toHaveText("Connected");
    await expect(azure.getByTestId("subscription-notice")).toHaveText(
      "1 new subscription found, not monitored.",
    );
    const graph = staff.getByRole("region", { name: /^Microsoft Graph of/ });
    await expect(graph.getByText("Alpha staff directory")).toBeVisible();
    // The connection is accepted; what is missing is said about the data.
    await expect(graph.getByTestId("connection-status")).toHaveText("Connected");
    await expect(graph.getByTestId("data-notice")).toContainText("Data incomplete.");
    await graph.getByRole("button", { name: "See what" }).click();
    // The line has the state in one word; the reason is in its details.
    const groups = page.getByTestId("source-directory_groups");
    await expect(groups).toContainText("Unavailable");
    await expect(groups).not.toContainText("Microsoft refused");
    await groups.getByRole("button", { name: /^View details/ }).click();
    await expect(page.getByRole("dialog", { name: "Groups" })).toContainText(
      "Microsoft refused access to groups.",
    );
    await page.keyboard.press("Escape");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");

    // Found in Azure: the subscription that pays for it stays with its own tenant.
    const shoppers = page.getByTestId(`tenant-${ids.shoppers}`);
    await expect(shoppers.getByTestId("service-state")).toHaveText(["Not connected"]);
    await expect(shoppers).toContainText("Found in Azure. Nothing was read from it.");
    await shoppers.getByRole("button", { name: /^About/ }).click();
    await expect(page.getByTestId("billing-link")).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // The found directory opens its form right away: client, service and tenant are decided.
    // Its tenant differs from Azure's, so that is confirmed before anything is sent.
    await shoppers.getByRole("link", { name: /^Connect Microsoft Graph for/ }).click();
    await expect(step(page, 2)).toBeAttached();
    await expect(page.getByTestId("chosen-client")).toContainText("Alpha Retail");
    await expect(page.getByLabel("Tenant ID")).toHaveValue(ids.shoppers);
    await expect(page.locator("main")).toContainText("shoppers.example");
    await expect(page.getByLabel("Client secret")).toHaveValue("");
    await page.getByLabel("Client ID").fill(APP);
    await page.getByLabel("Client secret").fill(SECRET);
    await page.getByRole("button", { name: "Verify & connect" }).click();
    await expect(page.getByText(/^Confirm that CloudLedger may read this directory/)).toBeVisible();
    await page.getByRole("checkbox", { name: /may read this directory/ }).check();
    await page.getByRole("button", { name: "Verify & connect" }).click();
    await expect(page.getByRole("heading", { name: "Confirm this tenant" })).toBeVisible();
    await expect(page.locator("main")).toContainText("Nothing was sent to Microsoft or saved yet");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // The scope of a subscription opens its resources and keeps the directory's own data.
    await page.goto("/app/connections");
    await page.getByRole("button", { name: "Resources of Alpha Azure estate" }).click();
    await expect(page).toHaveURL(/\/app\/inventory/);
    await expect(page.getByTestId("scope-label")).toContainText("Alpha production");
    await expect(page.locator("main").getByText("shoppers.example").first()).toBeVisible();
    await page.goto("/app/identity");
    await expect(page.locator("main")).toContainText("Alpha staff directory");
    await page.goto("/app/connections");
    await expect(page.getByTestId(`tenant-${ids.staff}`)).toContainText("Alpha staff directory");
  });
}

test("a member of another client and a viewer see no directory that is not theirs to see", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const owner = await createUserWithOrganization("tenants-roles");
  const [alpha, beta] = await Promise.all([
    createOrganizationClient(owner.organizationId, "Alpha Retail"),
    createOrganizationClient(owner.organizationId, "Beta Logistics"),
  ]);
  const ids = await createTwoDirectories(owner.organizationId, alpha);
  const [viewer, other] = await Promise.all([
    createOrganizationMember(owner.organizationId, "tenants-viewer", "viewer"),
    createOrganizationMember(owner.organizationId, "tenants-other", "admin", [beta]),
  ]);
  const page = await (await browser.newContext()).newPage();
  await signIn(page, viewer);
  await page.goto("/app/connections");
  await expect(page.getByTestId(`tenant-${ids.staff}`)).toBeVisible();
  await expect(page.getByTestId(`tenant-${ids.shoppers}`)).toHaveCount(0);
  await expect(page.locator("main").getByRole("link", { name: /^Connect/ })).toHaveCount(0);
  await page.context().close();

  const second = await (await browser.newContext()).newPage();
  await signIn(second, other);
  await second.goto("/app/connections");
  await expect(second.getByText("No connections yet")).toBeVisible();
  for (const id of [ids.staff, ids.shoppers])
    await expect(second.locator("main")).not.toContainText(id);
  await second.context().close();
});

test("the dashboard lists Microsoft Graph connections too, each under its client", async ({
  page,
}) => {
  const owner = await createUserWithOrganization("dashboard-graph");
  const [alpha, beta] = await Promise.all([
    createOrganizationClient(owner.organizationId, "Alpha Retail"),
    createOrganizationClient(owner.organizationId, "Beta Logistics"),
  ]);
  await createConnectionWithCapabilities(owner.organizationId, alpha, "Alpha Azure", {});
  await createConnectionWithCapabilities(
    owner.organizationId,
    beta,
    "Beta directory",
    {},
    { provider: "microsoft_graph", status: "error" },
  );
  await signIn(page, owner);

  const card = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText("State and last sync", { exact: true }) });
  await expect(card.getByRole("listitem")).toHaveCount(2);
  const directory = card.getByRole("listitem").filter({ hasText: "Beta directory" });
  await expect(directory).toContainText("Beta directory (Microsoft Graph)");
  await expect(directory).toContainText("Beta Logistics · never synced");
  // A directory that needs attention is visible here, not only on its own page.
  await expect(directory.getByTestId("service-status")).toHaveAttribute("data-state", "failed");

  await page
    .getByRole("combobox", { name: /Select client scope/ })
    .filter({ visible: true })
    .first()
    .click();
  await page.getByRole("option", { name: /Beta Logistics/ }).click();
  await expect(card.getByRole("listitem")).toHaveCount(1);
  await expect(directory).toBeVisible();
  await expect(card).not.toContainText("No cloud connections");
});
