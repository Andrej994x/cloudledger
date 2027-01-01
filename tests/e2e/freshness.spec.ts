import { expect, test } from "@playwright/test";
import { signIn } from "./support/sign-in";
import {
  createConnectionWithCapabilities,
  createOrganizationClient,
  createOrganizationMember,
  createUserWithOrganization,
} from "./support/users";

/**
 * C1-13 / AC-C1-05: with no synchronization job and no worker, a Viewer sees a connection whose
 * last complete costs result is older than the organization's threshold as stale, with the
 * last complete time and age, on the connection list, its details, the dashboard tile and the
 * Action Center. A capability that never completed is never stale; an attempted read without a
 * complete result names its latest outcome (F-02, CBD-31).
 */
test("a Viewer sees stale data on every C1 surface with no worker running (C1-13)", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createUserWithOrganization("fresh-owner");
  const clientId = await createOrganizationClient(owner.organizationId, "Freshness Client");
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const connectionId = await createConnectionWithCapabilities(
    owner.organizationId,
    clientId,
    "Stale Azure",
    {
      inventory: { status: "available", lastCompleteAt: hoursAgo(1), checkedAt: hoursAgo(1) },
      costs: { status: "partial", lastCompleteAt: hoursAgo(24 * 5), checkedAt: hoursAgo(1) },
      metrics: { status: "error", message: "Azure Monitor could not be read." },
    },
  );
  const viewer = await createOrganizationMember(owner.organizationId, "fresh-viewer", "viewer");
  await signIn(page, viewer);

  await page.goto("/app/connections");
  // Connected is one answer, that something is missing another one; what it is stands in the details.
  const row = page.getByTestId(`azure-connection-${connectionId}`);
  await expect(row.getByTestId("connection-status")).toHaveText("Connected");
  await expect(row.getByTestId("data-notice")).toContainText("Data incomplete.");
  await row.getByRole("button", { name: "See what" }).click();
  await expect(page.getByTestId("source-metrics")).toContainText("Unavailable");
  await page.getByRole("dialog").getByRole("tab", { name: "Overview" }).click();
  const state = page.getByRole("dialog").getByTestId("data-state");
  await expect(state).toContainText("1 of 21 up to date");
  await state.getByRole("button").click();
  const sources = page.getByRole("dialog", { name: "Data sources of Stale Azure" });
  await expect(sources).toContainText("costs");
  await expect(sources).toContainText("metrics: The latest read failed.");
  await page.keyboard.press("Escape");

  await page.goto(`/app/connections?connection=${connectionId}`);
  await page.getByRole("dialog").getByRole("tab", { name: "Data sources" }).click();
  await expect(page.getByTestId("source-costs")).toContainText("5 days ago");
  // F-02 (CBD-31): an attempted read without a complete result is named, never "not yet collected".
  await expect(page.getByTestId("source-metrics")).toContainText("Unavailable");
  await expect(page.getByText("Not yet collected")).toHaveCount(0);

  await page.goto("/app");
  await expect(page.getByTestId("dashboard-data-notice")).toContainText(
    /Stale Azure \(Azure\): stale, last complete read 5 days ago \(costs\)/,
  );

  await page.goto("/app/actions");
  await expect(page.getByText("Data from Stale Azure (Azure) is stale")).toBeVisible();
});
