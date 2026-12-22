import { expect, test } from "@playwright/test";
import { settle } from "./open-screen";
import { probe } from "./probe";

/** The page of the error boundary: shown when a part of the application cannot be loaded. */
test("the error page is usable on the smallest phone and on a desktop", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cloudledger.demo.tour.v1", "done"));
  // The demo keeps its changes here; a value of the wrong shape makes the page fail to render.
  await page.goto("/demo");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.route("**/_next/static/chunks/**", (route) => route.abort());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("link", { name: "Costs", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
  for (const [width, height] of [
    [1440, 900],
    [320, 568],
    [568, 320],
  ] as const) {
    await page.setViewportSize({ width, height });
    await settle(page);
    expect((await probe(page, false)).problems, `${width}×${height}`).toEqual([]);
    const again = page.getByRole("button", { name: "Try again" });
    await again.scrollIntoViewIfNeeded();
    await expect(again).toBeInViewport();
  }
});
