import { expect, test, type Page } from "@playwright/test";
import {
  createOrganizationClient,
  createOrganizationMember,
  createUserWithOrganization,
} from "./support/users";

/**
 * O-03 re-run: the audit's route matrix recorded unresolved outcomes ("H?": heading missing or
 * timeout) for a client-restricted cloud engineer on /app/recommendations, /app/governance and
 * /app/connections, and for the cloud engineer and viewer on /app/audit. Every page must render
 * its heading — including when the role may not use the page, where the heading stays and the
 * page explains the restriction — without an error boundary or an uncaught page error.
 */

const ROUTES: [string, string][] = [
  ["/app", "Dashboard"],
  ["/app/inventory", "Inventory"],
  ["/app/costs", "Costs"],
  ["/app/security", "Security posture"],
  ["/app/recommendations", "Recommendations"],
  ["/app/governance", "Governance"],
  ["/app/connections", "Cloud connections"],
  ["/app/reports", "Reports"],
  ["/app/notifications", "Notifications"],
  ["/app/audit", "Audit log"],
  ["/app/settings", "Settings"],
];

async function signIn(page: Page, user: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app/);
}

test("every role renders every page heading (O-03)", async ({ browser }) => {
  test.setTimeout(420_000);
  const owner = await createUserWithOrganization("o03-owner");
  const clientA = await createOrganizationClient(owner.organizationId, "O-03 Client A");
  await createOrganizationClient(owner.organizationId, "O-03 Client B");
  const members = {
    engineer: await createOrganizationMember(owner.organizationId, "o03-eng", "cloud_engineer"),
    viewer: await createOrganizationMember(owner.organizationId, "o03-viewer", "viewer"),
    restricted: await createOrganizationMember(
      owner.organizationId,
      "o03-restricted",
      "cloud_engineer",
      [clientA],
    ),
  };

  const failures: string[] = [];
  for (const [role, user] of Object.entries(members)) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await signIn(page, user);
    for (const [route, heading] of ROUTES) {
      await page.goto(route);
      const h1 = page.getByRole("heading", { level: 1, name: heading, exact: true });
      try {
        await expect(h1).toBeVisible({ timeout: 20_000 });
      } catch {
        failures.push(`${role} ${route}: no "${heading}" heading`);
      }
      if ((await page.getByText("Something went wrong").count()) > 0)
        failures.push(`${role} ${route}: error boundary`);
    }
    if (errors.length) failures.push(`${role}: page errors ${errors.join(" | ")}`);
    await context.close();
  }
  expect(failures).toEqual([]);
});
