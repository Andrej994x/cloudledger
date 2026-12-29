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
  await expect(page.getByTestId(`azure-connection-${connectionId}`)).toContainText(
    "Unavailable: metrics. Stale: costs.",
  );

  await page.goto(`/app/connections?connection=${connectionId}`);
  await page.getByRole("dialog").getByRole("tab", { name: "Data sources" }).click();
  await expect(page.getByText(/Last complete result .* \(5 days ago\)$/)).toBeVisible();
  await expect(page.getByText("Stale", { exact: true }).first()).toBeVisible();
  // F-02 (CBD-31): an attempted read without a complete result is named, never "not yet collected".
  await expect(page.getByText("Latest read failed; no complete read yet").first()).toBeVisible();
  await expect(page.getByText("Not yet collected")).toHaveCount(0);

  await page.goto("/app");
  await expect(page.getByTestId("dashboard-data-notice")).toContainText(
    /Stale Azure: stale, last complete read 5 days ago \(costs\)/,
  );

  await page.goto("/app/actions");
  await expect(page.getByText("Data from Stale Azure is stale")).toBeVisible();
});
