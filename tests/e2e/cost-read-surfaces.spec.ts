import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./support/sign-in";
import {
  createConnectionWithCapabilities,
  createOrganizationClient,
  createSubscriptionWithResource,
  createUserWithOrganization,
  reportRows,
} from "./support/users";

/**
 * F-01, F-07 and F-08 (CBD-31) on every cost surface, against a disposable stack with synthetic,
 * labelled rows and no provider read:
 * - a cost read that Azure throttled, with no cost records, is never shown as "no spend", zero
 *   or a free resource; every surface names the read state instead;
 * - after a complete read with no records, the same surfaces say Azure returned none;
 * - Microsoft's subscription state is shown as returned, as context only;
 * - opening report views records nothing (OD-30-5).
 */
const THROTTLED = {
  status: "error",
  message:
    "Azure is limiting requests (throttling, HTTP 429). CloudLedger waited and retried, but the limit persisted",
  checkedAt: new Date(Date.now() - 3_600_000).toISOString(),
};
const NO_SPEND =
  /No spend|no cost records have been|Some resources are free|No cost data is available/i;

async function expectNoFalseZero(page: Page) {
  await expect(page.getByText(NO_SPEND)).toHaveCount(0);
}

test("a throttled cost read is named on every cost surface, never shown as no spend", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const owner = await createUserWithOrganization("cost-throttled");
  const clientId = await createOrganizationClient(owner.organizationId, "Synthetic Cost Client");
  const connectionId = await createConnectionWithCapabilities(
    owner.organizationId,
    clientId,
    "Synthetic Throttled Azure",
    { costs: THROTTLED },
  );
  const { resourceId } = await createSubscriptionWithResource(
    owner.organizationId,
    clientId,
    connectionId,
    { state: "Warned" },
  );
  await signIn(page, owner);

  await page.goto("/app");
  await expect(page.getByTestId("cost-empty").first()).toContainText("Cost read limited by Azure");
  await expectNoFalseZero(page);
  // C7.3: the page shows a short sentence; Azure's own message is one click away, unchanged.
  await expect(page.locator("main")).not.toContainText("HTTP 429");
  await page
    .getByRole("button", { name: /View details/ })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toContainText(THROTTLED.message);
  await page.keyboard.press("Escape");
  // F-07: availability counts state their Resource Health coverage.
  await expect(page.getByTestId("resources-health-hint")).toContainText(
    "Availability unknown: no Azure Resource Health data",
  );
  // F-06: the attention list is described by its actual order.
  await expect(page.getByText(/^(Newest of \d+ open items?|Open items)$/)).toBeVisible();
  // F-08: Microsoft's subscription state, unchanged.
  await expect(page.getByTestId("subscription-states").first()).toContainText(
    "Synthetic subscription",
  );
  await expect(page.getByTestId("subscription-state").first()).toHaveText("Warned");

  await page.goto("/app/clients");
  await expect(page.getByTestId("cost-empty").first()).toContainText("Cost read limited by Azure");
  await expectNoFalseZero(page);

  await page.goto(`/app/clients/${clientId}`);
  await expect(page.getByTestId("cost-empty").first()).toBeVisible();
  await expectNoFalseZero(page);

  await page.goto(`/app/inventory/${resourceId}`);
  await expect(page.getByTestId("subscription-state")).toHaveText("Warned");
  await page.getByRole("tab", { name: "Costs" }).click();
  await expect(page.getByText(/Whether this resource has costs is unknown/)).toBeVisible();
  await expectNoFalseZero(page);

  // Costs has no amount at all: its one message gives the reason, in place of every tile and chart.
  await page.goto("/app/costs");
  const unavailable = page.getByRole("main").getByRole("note");
  await expect(unavailable).toHaveCount(1);
  await expect(unavailable).toContainText("Cost read limited by Azure");
  await expect(unavailable).toContainText("Azure limited the request.");
  await expect(page.getByTestId("cost-empty")).toHaveCount(0);
  await expect(page.getByTestId("cost-coverage-notice")).toHaveCount(0);
  await expectNoFalseZero(page);

  // These show more than costs and name the state of the cost read in a notice.
  for (const path of ["/app/budgets", "/app/projects"]) {
    await page.goto(path);
    const notice = page.getByTestId("cost-coverage-notice");
    await expect(notice, path).toContainText("Cost data is unavailable.");
    // The provider's own words are one step away.
    await notice.getByRole("button", { name: /details/i }).click();
    await expect(page.getByText(/Azure limited the request\./).first(), path).toBeVisible();
    await page.keyboard.press("Escape");
    await expectNoFalseZero(page);
  }

  await page.goto("/app/inventory");
  await expect(page.getByTestId("subscription-states")).toContainText("Warned");

  // Reports: the preview names the read state and is not recorded.
  await page.goto("/app/reports/view?type=monthly_cost&from=2026-11-01&to=2026-11-30");
  await expect(page.getByTestId("cost-empty")).toContainText("Cost read limited by Azure");
  await page.goto("/app/reports/view?type=executive&from=2026-11-01&to=2026-11-30");
  await expect(page.getByText("Cost read limited by Azure").first()).toBeVisible();
  await expectNoFalseZero(page);
  await page.waitForTimeout(500);
  expect(await reportRows(owner.organizationId)).toEqual([]);
});

test("after a complete read with no records the surfaces say Azure returned none", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createUserWithOrganization("cost-complete");
  const clientId = await createOrganizationClient(
    owner.organizationId,
    "Synthetic Complete Client",
  );
  const done = new Date(Date.now() - 3_600_000).toISOString();
  const connectionId = await createConnectionWithCapabilities(
    owner.organizationId,
    clientId,
    "Synthetic Complete Azure",
    { costs: { status: "available", lastCompleteAt: done, checkedAt: done } },
  );
  await createSubscriptionWithResource(owner.organizationId, clientId, connectionId, {
    costCompleteAt: done,
    costHistoryFrom: "2026-01-01",
  });
  await signIn(page, owner);

  await page.goto("/app");
  await expect(page.getByTestId("cost-empty").first()).toContainText("None returned");
  // An Enabled subscription is not called out on the compact lines.
  await expect(page.getByTestId("subscription-states")).toHaveCount(0);
  await page.goto("/app/costs");
  await expect(page.getByTestId("cost-coverage-notice")).toHaveCount(0);
  await page.goto("/app/reports/view?type=monthly_cost&from=2026-11-01&to=2026-11-30");
  await expect(page.getByTestId("cost-empty")).toContainText(
    "Azure Cost Management returned no costs for this period and scope",
  );
});
