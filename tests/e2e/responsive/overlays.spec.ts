import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { settle } from "./open-screen";
import { probe, type Probe } from "./probe";
import type { Access } from "./screens";
import { OVERLAY_VIEWPORTS } from "./viewports";
import { storageFor } from "./workspaces";

/**
 * Every dialog, sheet, menu and popover (C7.1): it fits the screen, nothing in it is cut, and
 * each of its controls can be reached, also on a phone held sideways and while an on-screen
 * keyboard covers half of the page.
 */

const OUT = process.env.RESPONSIVE_OUT ?? path.join("test-results", "responsive");
const RECORD_ONLY = process.env.RESPONSIVE_RECORD === "1";
const SHOTS = new Set((process.env.RESPONSIVE_SHOTS ?? "").split(",").filter(Boolean));
const ONLY = new RegExp(process.env.RESPONSIVE_SCREENS ?? "");

interface Overlay {
  id: string;
  access: Access;
  path: string;
  open: (page: Page) => Promise<void>;
  /** Runs once, before the first page is loaded. */
  prepare?: (page: Page) => Promise<void>;
  /** `open` changes a value, so closing asks whether to discard it. */
  changed?: boolean;
}

const press = (name: string | RegExp) => async (page: Page) =>
  page.getByRole("button", { name }).filter({ visible: true }).first().click();
const menuItem = (menu: RegExp, item: string | RegExp) => async (page: Page) => {
  await press(menu)(page);
  await page.getByRole("menuitem", { name: item }).click();
};
const scope = (name: RegExp) => async (page: Page) =>
  page
    .locator("header")
    .locator("button")
    .filter({ visible: true })
    .and(page.getByRole("combobox", { name }).or(page.getByRole("button", { name })))
    .first()
    .click();

/** On a phone, a page with many filters keeps them behind one button. */
const filter = (role: "button" | "combobox", name: string) => async (page: Page) => {
  const filters = page.getByRole("group", { name: "Filters" });
  const all = filters.getByRole("button", { name: "All filters" });
  if (await all.isVisible()) await all.click();
  await filters.getByRole(role, { name }).click();
};

const demo = (id: string, at: string, open: Overlay["open"]): Overlay => ({
  id,
  access: "demo",
  path: `/demo${at}`,
  open,
});
const live = (id: string, at: string, open: Overlay["open"]): Overlay => ({
  id,
  access: "dense",
  path: `/app${at}`,
  open,
});

const connection = async (page: Page) =>
  page
    .getByRole("button", { name: /^Details: / })
    .first()
    .click();

/** Shows the synthetic connections as service principals, which have more actions. Reads only. */
const asServicePrincipal = async (page: Page) => {
  await page.route("**/rest/v1/cloud_connections**", async (route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    await route.fulfill({
      response,
      json: Array.isArray(body)
        ? body.map((c: object) => ({
            ...c,
            is_synthetic: false,
            auth_method: "service_principal",
            new_subscriptions: "include",
          }))
        : body,
    });
  });
};
const managed = (id: string, button: string): Overlay => ({
  ...live(id, "/connections", async (page) => {
    await connection(page);
    await page.getByRole("dialog").getByRole("tab", { name: "Authentication" }).click();
    await page.getByRole("dialog").getByRole("button", { name: button }).click();
    await expect(page.locator("[role=dialog],[role=alertdialog]")).toHaveCount(2);
  }),
  prepare: asServicePrincipal,
});

const OVERLAYS: Overlay[] = [
  // Shell
  live("client-switcher", "", scope(/Select client scope/)),
  live("scope-refiner", "", scope(/Refine/)),
  live("organization-menu", "", scope(/^Organization:/)),
  live("account-menu", "", press(/account menu for/)),
  live("notifications", "", press(/Notifications/)),
  live("theme-menu", "", press("Change theme")),
  live("search", "", press(/^Search/)),
  live("reset-workspace", "", press("Reset workspace")),
  demo("reset-demo", "", press("Reset Demo")),
  // Inventory and map
  live("inventory-columns", "/inventory", press("Columns")),
  live("inventory-views", "/inventory", press(/Saved views/)),
  live("inventory-save-view", "/inventory", menuItem(/Saved views/, "Save current view as…")),
  live("inventory-filter", "/inventory", filter("button", "Resource group")),
  live("map-subscriptions", "/map", filter("combobox", "Subscription")),
  // Records
  live("finding", "/security", async (page) => page.locator("main td button").first().click()),
  live("recommendation", "/recommendations", async (page) =>
    page.locator("main td button").first().click(),
  ),
  live("alert", "/monitoring?tab=alerts", async (page) =>
    page.locator("main td button").first().click(),
  ),
  live("change", "/changes", press(/^View details/)),
  live("change-azure", "/changes?tab=azure", press(/^View details/)),
  live("policy-state", "/governance?tab=policy", async (page) =>
    page.locator("main tbody").last().getByRole("button").first().click(),
  ),
  live("directory-application", "/identity?tab=applications", async (page) => {
    const choose = page.getByRole("region", { name: "Choose a directory" });
    const row = page.locator("main tbody td button").first();
    await expect(choose.or(row).first()).toBeVisible();
    if (await choose.isVisible()) await choose.getByRole("button").first().click();
    await row.click();
  }),
  live("connection-sources", "/connections", async (page) => {
    await connection(page);
    await page.getByRole("dialog").getByRole("tab", { name: "Data sources" }).click();
  }),
  live("directory-data-sets", "/connections", async (page) => {
    const row = page.getByTestId(/^graph-connection-/).first();
    await row.getByRole("button", { name: /^Details/ }).click();
    await page.getByRole("dialog").getByRole("tab", { name: "Data sets" }).click();
    // The numbers are loaded: words of the loading state say nothing about the width.
    await expect(page.getByTestId("source-directory_users")).toContainText(/\d/);
  }),
  live("data-set-details", "/connections", async (page) => {
    const row = page.getByTestId(/^graph-connection-/).first();
    await row.getByRole("button", { name: /^Details/ }).click();
    await page.getByRole("dialog").getByRole("tab", { name: "Data sets" }).click();
    await page
      .getByTestId("source-directory_groups")
      .getByRole("button", { name: /^View details/ })
      .click();
  }),
  live("connection", "/connections", connection),
  {
    ...live("connection-managed", "/connections", async (page) => {
      await connection(page);
      await page
        .getByRole("dialog")
        .getByRole("tab", { name: /^Subscriptions/ })
        .click();
      await expect(page.getByRole("dialog").getByRole("checkbox")).not.toHaveCount(0);
    }),
    prepare: asServicePrincipal,
  },
  managed("connection-replace-secret", "Replace secret"),
  managed("connection-revoke", "Revoke credential"),
  managed("connection-remove", "Remove connection"),
  // Forms and confirmations
  live("client-new", "/clients", press("New client")),
  live("client-archive", "/clients", async (page) => {
    await page.locator("main").getByRole("link", { name: "Horizon Digital" }).first().click();
    await press("Archive")(page);
  }),
  live("project-new", "/projects", press("New project")),
  live("rule-new", "/projects", press("New rule")),
  live("rule-delete", "/projects", async (page) => {
    await page
      .getByRole("tab", { name: /rules/i })
      .click({ timeout: 1000 })
      .catch(() => undefined);
    await menuItem(/^Actions for/, "Delete")(page);
  }),
  live("budget-new", "/budgets", press("New budget")),
  live("budget-edit", "/budgets", menuItem(/^Actions for/, "Edit")),
  live("budget-delete", "/budgets", menuItem(/^Actions for/, "Delete")),
  live("policy-edit", "/governance", press("Edit organization default")),
  live("invite-member", "/settings?tab=members", press("Invite member")),
  {
    ...live("invite-member-clients", "/settings?tab=members", async (page) => {
      await press("Invite member")(page);
      await page.getByRole("combobox", { name: "Client access" }).click();
      await page.getByRole("option", { name: "Only selected clients" }).click();
      await expect(page.getByRole("dialog").getByRole("checkbox")).not.toHaveCount(0);
    }),
    changed: true,
  },
  // The member is restricted to some clients, so the dialog lists them all.
  live("member-role", "/settings?tab=members", async (page) => {
    await menuItem(/^Actions for .*viewer/i, "Change role or access")(page);
    await expect(page.getByRole("dialog").getByRole("checkbox")).not.toHaveCount(0);
  }),
  live("member-remove", "/settings?tab=members", menuItem(/^Actions for/, /Remove|Leave/)),
  live("delete-account", "/settings?tab=profile", press("Delete account…")),
  // A demo workspace needs no authenticator; the owner of a real organization has one.
  {
    ...live("authenticator-remove", "/settings?tab=security", async (page) =>
      page.getByRole("button", { name: "Remove", exact: true }).first().click(),
    ),
    access: "sparse",
  },
];

const LAYER = "[role=dialog],[role=alertdialog],[role=menu],[role=listbox]";

// The default configuration runs the tests of one file in order; these do not depend on each other.
test.describe.configure({ mode: "parallel" });

for (const touch of [true, false]) {
  const viewports = OVERLAY_VIEWPORTS.filter((v) => v.touch === touch);
  for (const overlay of OVERLAYS.filter((o) => ONLY.test(o.id))) {
    test(`${overlay.id} is usable at ${touch ? "touch" : "mouse"} viewports`, async ({
      browser,
      baseURL,
      browserName,
    }, info) => {
      test.setTimeout(180_000);
      const context = await browser.newContext({
        baseURL,
        storageState: await storageFor(browser, baseURL!, overlay.access),
        viewport: { width: viewports[0]!.width, height: viewports[0]!.height },
        reducedMotion: "reduce",
        hasTouch: touch,
        ...(browserName !== "firefox" && { isMobile: touch }),
        deviceScaleFactor: touch ? 2 : 1,
      });
      const rows: (Probe & { viewport: string })[] = [];
      try {
        const page = await context.newPage();
        await overlay.prepare?.(page);
        for (const v of viewports) {
          await page.setViewportSize({ width: v.width, height: v.height });
          await page.goto(overlay.path);
          await expect(page.locator("h1").first()).toBeVisible({ timeout: 30_000 });
          await settle(page);
          await overlay.open(page);
          await expect(page.locator(LAYER).filter({ visible: true }).first()).toBeVisible();
          await settle(page, 250);
          rows.push({ viewport: v.id, ...(await probe(page, touch)) });
          if (SHOTS.has(v.id)) {
            const dir = path.join(OUT, "overlays", info.project.name, v.id);
            mkdirSync(dir, { recursive: true });
            await page.screenshot({
              path: path.join(dir, `${overlay.id}.jpg`),
              type: "jpeg",
              quality: 60,
            });
          }
          // Escape closes every one of them, the top one first.
          const open = page.locator(LAYER).filter({ visible: true });
          const discard = page.getByRole("alertdialog", { name: "Discard your changes?" });
          for (let left = (await open.count()) - 1; left >= 0; left--) {
            await page.keyboard.press("Escape");
            // A form that was changed asks first.
            if (overlay.changed && left === 0)
              await discard.getByRole("button", { name: "Discard" }).click();
            await expect.poll(() => open.count()).toBeLessThanOrEqual(left);
          }
        }
      } finally {
        await context.close();
      }
      const dir = path.join(OUT, "overlay-results", info.project.name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, `${overlay.id}.${touch ? "touch" : "mouse"}.json`),
        JSON.stringify({
          screen: overlay.id,
          route: overlay.path,
          access: overlay.access,
          touch,
          rows,
        }),
      );
      const found = rows.flatMap((r) =>
        r.problems.map((p) => `${r.viewport} ${p.kind}: ${p.detail}`),
      );
      if (!RECORD_ONLY) expect(found).toEqual([]);
    });
  }
}
