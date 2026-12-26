import { expect, test, type Page } from "@playwright/test";
import {
  auditEvents,
  createConnectionWithCapabilities,
  createOrganizationClient,
  createOrganizationMember,
  createTwoDirectories,
  createUserWithOrganization,
  createWaitingSubscriptions,
  subscriptionDecisions,
} from "./support/users";
import { signIn } from "./support/sign-in";

/**
 * Connecting, from the client to the choice of subscriptions (owner request 2026-12-26), in the
 * browser against the disposable stack. Nothing is sent to Microsoft: the steps end before a
 * credential is entered, and the found subscriptions are stored as the server stores them.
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

test("the start leads each combination to its own steps", async ({ page }) => {
  test.setTimeout(120_000);
  const { owner, alpha, beta } = await setUp("connect-start");
  await signIn(page, owner);
  const go = page.getByRole("link", { name: "Continue" });
  const choose = (name: RegExp) => page.getByRole("radio", { name }).check();

  // A client without a connection: both, with one application.
  await page.goto("/app/connections/new");
  await expect(page.getByRole("radio")).toHaveCount(0);
  await page.getByRole("combobox", { name: "Client", exact: true }).click();
  await page.getByRole("option", { name: "Beta Logistics" }).click();
  await choose(/^Both/);
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await expect(page.getByRole("region", { name: "Azure: a role" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Directory: Microsoft Graph permissions" }),
  ).toBeVisible();
  await choose(/^One App Registration/);
  await go.click();
  await expect(page).toHaveURL(new RegExp(`type=shared&client=${beta}`));
  await expect(page.getByTestId("chosen-client")).toContainText("Beta Logistics");

  // "Change" returns to the start with what was chosen; two applications begin with Azure.
  await page.getByTestId("chosen-client").getByRole("link", { name: "Change" }).click();
  await expect(page.getByRole("radio", { name: /^Both/ })).toBeChecked();
  await choose(/^Two App Registrations/);
  await go.click();
  await expect(page.getByText(/Part 1 of 2: Azure/)).toBeVisible();

  // A client with Azure: it is shown with its state, and only the directory is added.
  await page.goto(`/app/connections/new?client=${alpha}&see=both`);
  const has = page.getByTestId("client-has");
  await expect(has).toContainText("Alpha Azure");
  await expect(has).toContainText("Choose subscriptions");
  await expect(page.getByText(/Only a directory is added/)).toBeVisible();
  await choose(/Tenant of the Azure connection/);
  await choose(/^One App Registration: the one of Alpha Azure/);
  await go.click();
  await expect(page).toHaveURL(/type=shared&source=/);
});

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
    await expect(page.getByTestId("waiting-subscriptions")).toContainText(
      "3 subscriptions found. No data is collected before the choice.",
    );
    await expect(page.getByRole("button", { name: "Sync now" })).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Choose subscriptions" }).click();

    const sheet = page.getByRole("dialog");
    for (const name of NAMES)
      await expect(sheet.getByRole("checkbox", { name, exact: true })).not.toBeChecked();
    // With the keyboard: the checkbox, then the button that saves without starting anything.
    await sheet.getByRole("checkbox", { name: "Sandbox", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(sheet.getByText("1 of 3 selected")).toBeVisible();
    await sheet.getByRole("button", { name: "Save only" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Choice saved")).toBeVisible();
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
    await expect(
      page.getByRole("dialog").getByRole("radio", { name: /^Monitor automatically/ }),
    ).toBeChecked();
    await expect(page.getByRole("dialog").getByRole("checkbox", { name: "Sandbox" })).toBeChecked();
  });
}

test("a viewer sees what waits and cannot choose; a member of another client sees nothing", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { owner, beta, connection } = await setUp("choice-roles");
  const [viewer, other] = await Promise.all([
    createOrganizationMember(owner.organizationId, "choice-viewer", "viewer"),
    createOrganizationMember(owner.organizationId, "choice-other", "admin", [beta]),
  ]);
  const page = await (await browser.newContext()).newPage();
  await signIn(page, viewer);
  await page.goto(`/app/connections?connection=${connection}`);
  const sheet = page.getByRole("dialog");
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
  await second.getByRole("combobox", { name: "Client", exact: true }).click();
  await expect(second.getByRole("option")).toHaveText(["Beta Logistics"]);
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
    const azure = staff.getByRole("region", { name: /^Azure infrastructure of/ });
    await expect(azure.getByText("Alpha production", { exact: true })).toBeVisible();
    await expect(azure.getByTestId("waiting-subscriptions")).toContainText("1 new subscription");
    await expect(azure.getByTestId("tenant-not-confirmed")).toHaveCount(0);
    const graph = staff.getByRole("region", { name: /^Microsoft Graph of/ });
    await expect(graph.getByText("Alpha staff directory")).toBeVisible();
    await expect(graph.getByTestId("fact-permissions")).toContainText("Partial: 1 of 4 refused");
    await expect(graph.getByText("No access", { exact: true })).toBeVisible();

    // Found in Azure: the subscription that pays for it stays with its own tenant.
    const shoppers = page.getByTestId(`tenant-${ids.shoppers}`);
    await expect(shoppers.getByText("Detected, not connected")).toBeVisible();
    await expect(shoppers.getByTestId("billing-link")).toBeVisible();
    await expect(shoppers.getByText("Alpha production")).toHaveCount(0);
    await expect(shoppers.getByTestId("service-state")).toHaveText([
      "Not configured",
      "Detected, authorization required",
    ]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // The found directory opens its own steps with its tenant ID and no secret. The review comes
    // before anything is sent; the test ends there.
    await shoppers.getByRole("link", { name: /^Connect Microsoft Graph for/ }).click();
    await page.getByRole("button", { name: /^Continue/ }).click();
    await page.getByRole("button", { name: /^Enter credentials/ }).click();
    await expect(page.getByLabel("Directory (tenant) ID")).toHaveValue(ids.shoppers);
    await expect(page.getByLabel("Client secret value")).toHaveValue("");
    await page.getByLabel("Connection name").fill("Alpha shoppers");
    await page.getByLabel("Application (client) ID").fill("00000000-0000-4000-8000-0000000000e1");
    await page.getByLabel("Client secret value").fill("E2E_ONLY_not_a_secret");
    await page.getByRole("checkbox", { name: /whole tenant may be read/ }).check();
    await page.getByRole("button", { name: /^Continue to review/ }).click();
    await expect(page.getByRole("heading", { name: "Review" })).toBeFocused();
    await expect(page.locator("main")).toContainText("Nothing was sent to Microsoft or saved yet");
    await expect(page.locator("main")).toContainText("shoppers.example");
    await expect(page.locator("main")).not.toContainText("E2E_ONLY");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // The scope of a subscription opens its resources and keeps the directory's own data.
    await page.goto("/app/connections");
    await page
      .getByRole("button", { name: "Resource groups and resources of Alpha production" })
      .click();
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
  await expect(second.getByText("No connection yet")).toBeVisible();
  for (const id of [ids.staff, ids.shoppers])
    await expect(second.locator("main")).not.toContainText(id);
  await second.context().close();
});
