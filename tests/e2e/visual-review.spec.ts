import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Visual review capture (R41, G-08). Not part of `pnpm test:e2e`: run `pnpm visual-review`.
 * For every public page and each specified width it writes a full-page screenshot and a list
 * of elements whose text is clipped without an ellipsis (a common sign of a layout defect).
 * Synthetic demo data only. A person reviews the output; this file asserts only that each page
 * rendered.
 */

const OUT = "visual-review";
const WIDTHS = [1440, 1280, 768, 390];
const PAGES = [
  "/",
  "/security",
  "/login",
  "/signup",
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

const name = (p: string) => (p === "/" ? "landing" : p.slice(1).replaceAll("/", "-"));

for (const theme of ["light", "dark"] as const)
  for (const width of WIDTHS) {
    test(`capture at ${width}px, ${theme} theme`, async ({ page }) => {
      const dir = path.join(OUT, theme, String(width));
      mkdirSync(dir, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.addInitScript((t) => {
        window.localStorage.setItem("cloudledger.demo.tour.v1", "done");
        window.localStorage.setItem("theme", t);
      }, theme);
      const report: Record<string, string[]> = {};
      for (const p of PAGES) {
        await page.goto(p);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
          timeout: 20_000,
        });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        // Scroll through the page so lazy images load; a full-page capture does not scroll.
        await page.evaluate(async () => {
          for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 60));
          }
          window.scrollTo(0, 0);
        });
        await page.waitForTimeout(1000);
        report[p] = await page.evaluate(() => {
          const out: string[] = [];
          for (const el of document.querySelectorAll<HTMLElement>("body *")) {
            if (!el.childNodes.length || el.closest("[aria-hidden=true], .react-flow")) continue;
            const own = [...el.childNodes].some(
              (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim(),
            );
            if (!own) continue;
            // Visually hidden text (sr-only: a 1 px clipped box) is clipped on purpose.
            if (el.clientWidth <= 1 || el.closest(".sr-only")) continue;
            const style = getComputedStyle(el);
            if (style.textOverflow === "ellipsis" || style.overflowX === "visible") continue;
            if (style.overflowX === "auto" || style.overflowX === "scroll") continue;
            if (el.scrollWidth > el.clientWidth + 1 && el.getClientRects().length)
              out.push(`${el.tagName.toLowerCase()}: ${el.textContent!.trim().slice(0, 60)}`);
          }
          return out;
        });
        await page.screenshot({
          path: path.join(dir, `${name(p)}.png`),
          fullPage: true,
        });
      }
      writeFileSync(path.join(dir, "clipping.json"), JSON.stringify(report, null, 2));
    });
  }
