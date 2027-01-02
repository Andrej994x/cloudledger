import { expect, test, type Page } from "@playwright/test";
import "./support/env";

/**
 * Several Microsoft Entra directories of one client, in the public demo (synthetic data): the
 * reader chooses one, links open the right one, and a directory Azure names but nobody connected
 * is shown as that. Northstar has two directories; Meridian has one more in Azure only.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("cloudledger.demo.tour.v1", "done"));
});

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const width of [1280, 375]) {
  test(`choosing a directory at ${width}px shows its users only`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/demo/identity?tab=users");
    const choose = page.getByRole("region", { name: "Choose a directory" });
    await expect(choose).toBeVisible({ timeout: 20_000 });
    // No list is opened by itself.
    await expect(page.locator("main table")).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await choose.getByRole("button", { name: /^Northstar Customers/ }).click();
    await expect(page).toHaveURL(/connection=/);
    const main = page.locator("main");
    await expect(main.getByText("@northstar-customers.example").first()).toBeVisible();
    await expect(main.getByText("@northstar.example")).toHaveCount(0);
    // Why the email of customers is empty is said, not guessed.
    await expect(main.getByText(/Email can be empty although/).first()).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // The choice is in the address: it survives a reload and the other tabs.
    await page.reload();
    await expect(main.getByText("@northstar-customers.example").first()).toBeVisible();
    await page.getByRole("tab", { name: "Applications" }).click();
    await expect(page.getByRole("combobox", { name: "Directory" })).toContainText(
      "Northstar Customers",
    );
  });
}

test("a directory Azure names is shown as not connected, with source and limits", async ({
  page,
}) => {
  await page.goto("/demo/identity");
  const found = page.getByRole("region", { name: /not connected/i });
  await expect(found).toContainText("meridian-shoppers.example", { timeout: 20_000 });
  await found
    .getByRole("button", { name: /^About/ })
    .first()
    .click();
  const about = page.getByRole("dialog");
  await expect(about).toContainText("Azure inventory, resource type");
  await expect(about).toContainText("Not connected to Microsoft Graph");
  await page.keyboard.press("Escape");
  await found.getByRole("button", { name: /^How detection works/ }).click();
  await expect(page.getByRole("dialog")).toContainText("This list can be incomplete");
  await page.keyboard.press("Escape");
  // A connected directory is not listed there again.
  await expect(found).not.toContainText("northstar-customers.example");
});

for (const width of [1280, 375]) {
  test(`the numbers of a directory stand only in its details, each with its meaning, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/demo/connections");
    const rows = page.getByTestId(/^graph-connection-/);
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    for (const text of await rows.allInnerTexts())
      expect(text).not.toMatch(/\brecords?\b|At least/i);
    const open = async (name: string) => {
      await page.getByRole("button", { name: `Details: ${name}, Microsoft Graph` }).click();
      await page.getByRole("dialog").getByRole("tab", { name: "Data sets" }).click();
    };
    const line = (k: string) => page.getByTestId(`source-${k}`);

    await open("Northstar Entra ID");
    await expect(line("directory_users")).toContainText(/\d/);
    await expect(line("directory_users")).not.toContainText("—");
    await expect(line("directory_group_members")).toContainText(/With limits/);
    await expect(line("directory_group_members")).toContainText(/At least \d+/);
    // One line of text on a wide screen; what the limit means is in the details.
    await expect(line("directory_group_members")).not.toContainText("can be missing");
    if (width > 1000)
      expect((await line("directory_group_members").boundingBox())!.height).toBeLessThan(60);
    await line("directory_group_members")
      .getByRole("button", { name: /^View details/ })
      .click();
    const more = page.getByRole("dialog", { name: "Group members" });
    await expect(more).toContainText("Members can be missing");
    await expect(more).toContainText("Last complete read");
    await page.keyboard.press("Escape");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");

    // A refused list is unavailable, and never a zero.
    await open("Meridian Entra ID");
    await expect(line("directory_groups")).toContainText("Unavailable");
    await expect(line("directory_groups")).not.toContainText(/\b0\b/);
    await expect(line("directory_users")).toContainText(/\d/);
  });

  test(`a complete list of groups does not pass as complete membership at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/demo/identity?tab=groups");
    const choose = page.getByRole("region", { name: "Choose a directory" });
    await choose
      .getByRole("button", { name: /^Northstar/ })
      .filter({ hasNotText: "Customers" })
      .click({ timeout: 20_000 });
    const box = page.getByTestId("directory-read-group");
    await expect(box.getByTestId("list-read")).toContainText(/Read completely\s*Groups/);
    const members = box.getByTestId("relation-read-group_member");
    await expect(members).toContainText(/Read with limits\s*membership/i);
    await expect(members).toContainText(/Complete for \d+ of \d+ groups\./);
    await expect(members).not.toContainText("Read completely");
    await members.getByRole("button", { name: /^View details/ }).click();
    await expect(page.getByRole("dialog")).toContainText("Members can be missing");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}
