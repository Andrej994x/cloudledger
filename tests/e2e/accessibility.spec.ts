import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import "./support/env";
import { createOrganizationClient, createUserWithOrganization } from "./support/users";

/**
 * F-16 (R34.3): automated accessibility scan with axe-core on every public page, in the light
 * and the dark theme. Fails on any violation of the WCAG 2.0/2.1/2.2 A and AA rules and
 * axe's best practices, plus the opt-in check that an accessible name contains the visible
 * label. Automated checks do not prove full WCAG conformance; keyboard and screen-reader
 * checks are in docs/MANUAL_TESTING.md.
 */

const AXE = path.join(process.cwd(), "node_modules", "axe-core", "axe.min.js");

const PAGES = [
  "/",
  "/login",
  "/signup",
  "/forgot-password",
  "/verify-email?error=link",
  "/terms",
  "/privacy",
  "/demo",
  "/demo/actions",
  "/demo/clients",
  "/demo/inventory",
  "/demo/map",
  "/demo/projects",
  "/demo/costs",
  "/demo/budgets",
  "/demo/security",
  "/demo/monitoring",
  "/demo/changes",
  "/demo/recommendations",
  "/demo/governance",
  "/demo/connections",
  "/demo/reports",
  "/demo/notifications",
  "/demo/audit",
  "/demo/settings",
];

interface Violation {
  id: string;
  impact: string | null;
  nodes: { target: string[]; html?: string; failureSummary?: string }[];
}

async function scan(page: Page): Promise<Violation[]> {
  await page.addScriptTag({ path: AXE });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (...a: unknown[]) => Promise<unknown> } }).axe;
    const result = (await axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
      },
      rules: { "label-content-name-mismatch": { enabled: true } },
      resultTypes: ["violations"],
    })) as { violations: Violation[] };
    return result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => ({
        target: n.target as string[],
        html: n.html?.slice(0, 200),
        failureSummary: n.failureSummary?.split("\n").slice(0, 3).join(" "),
      })),
    }));
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`axe, ${theme} theme`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => {
        window.localStorage.setItem("cloudledger.demo.tour.v1", "done");
        window.localStorage.setItem("theme", t);
      }, theme);
    });

    for (const path of PAGES) {
      test(`${path} has no accessibility violations`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        // Charts and lazy panels settle after the first paint. "networkidle" is not used:
        // link prefetching can keep the network busy for the whole test.
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.waitForTimeout(750);
        const violations = await scan(page);
        expect(
          violations.map((v) => `${v.id} (${v.impact}): ${JSON.stringify(v.nodes.slice(0, 4))}`),
        ).toEqual([]);
      });
    }
  });
}

/** Signed-in pages share most components with the demo but have their own empty states. */
const APP_PAGES = [
  "/app",
  "/app/actions",
  "/app/clients",
  "/app/inventory",
  "/app/map",
  "/app/projects",
  "/app/costs",
  "/app/budgets",
  "/app/security",
  "/app/monitoring",
  "/app/changes",
  "/app/recommendations",
  "/app/governance",
  "/app/connections",
  "/app/connections/new",
  "/app/reports",
  "/app/notifications",
  "/app/audit",
  "/app/settings",
  "/app/settings?tab=profile",
];

test("signed-in pages have no accessibility violations", async ({ page }) => {
  test.setTimeout(300_000);
  const owner = await createUserWithOrganization("axe-owner");
  await createOrganizationClient(owner.organizationId, "Axe Client");
  await page.goto("/login");
  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Password", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app/);
  const found: string[] = [];
  for (const route of APP_PAGES) {
    await page.goto(route);
    await expect(page.locator("main h1").first(), route).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(750);
    for (const v of await scan(page))
      found.push(`${route} ${v.id} (${v.impact}): ${JSON.stringify(v.nodes.slice(0, 3))}`);
  }
  expect(found).toEqual([]);
});
