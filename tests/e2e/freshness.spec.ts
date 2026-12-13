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
 * Action Center. A capability that never completed reads "not yet collected", never stale.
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
  await expect(page.getByTestId("connection-freshness")).toContainText("Stale data: costs");

  await page.goto(`/app/connections?connection=${connectionId}`);
  await expect(page.getByText(/Last complete result .* \(5 days ago\)$/)).toBeVisible();
  await expect(page.getByText("Stale", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Not yet collected").first()).toBeVisible();

  await page.goto("/app");
  await expect(page.getByTestId("connection-freshness")).toContainText("Stale data: costs");

  await page.goto("/app/actions");
  await expect(page.getByText("Data from Stale Azure is stale")).toBeVisible();
});
