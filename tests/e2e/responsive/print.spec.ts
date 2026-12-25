import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { settle } from "./open-screen";
import { SELECTED_SCREENS, resolvePath } from "./screens";
import { storageFor } from "./workspaces";

/**
 * Printed reports (C7.1): on A4 and US Letter, upright and sideways, every report keeps the
 * same tables, rows and columns as on screen and nothing runs off the paper.
 */

const OUT = process.env.RESPONSIVE_OUT ?? path.join("test-results", "responsive");

/** Printable width in CSS px with the browser's default margins (about 1 cm). */
const PAPER = [
  { id: "A4", format: "A4", landscape: false, width: 718 },
  { id: "Letter", format: "Letter", landscape: false, width: 740 },
  { id: "A4-landscape", format: "A4", landscape: true, width: 1046 },
  { id: "Letter-landscape", format: "Letter", landscape: true, width: 980 },
] as const;

const REPORTS = SELECTED_SCREENS.filter(
  (s) => s.route.endsWith("/reports/view") && (s.access === "demo" || s.access === "dense"),
);

const content = (page: Page) =>
  page.evaluate(() => {
    const article = document.querySelector(".print-page")!;
    return {
      headings: [...article.querySelectorAll("h1,h2,h3")].map((h) => h.textContent!.trim()),
      cells: [...article.querySelectorAll("table")].map((t) => ({
        columns: t.querySelectorAll("thead th").length,
        rows: t.querySelectorAll("tbody tr").length,
      })),
    };
  });

// The default configuration runs the tests of one file in order; these do not depend on each other.
test.describe.configure({ mode: "parallel" });

for (const screen of REPORTS)
  test(`${screen.id} prints completely`, async ({ browser, baseURL, browserName }, info) => {
    const context = await browser.newContext({
      baseURL,
      storageState: await storageFor(browser, baseURL!, screen.access),
      viewport: { width: 390, height: 844 },
    });
    try {
      const page = await context.newPage();
      await page.goto(resolvePath(screen.path));
      await expect(page.locator(".print-page h1")).toBeVisible({ timeout: 30_000 });
      await settle(page, 500);
      const onScreen = await content(page);
      expect(onScreen.headings.length).toBeGreaterThan(1);

      // Printed from a phone: the paper decides the layout, not the screen.
      await page.emulateMedia({ media: "print" });
      for (const paper of PAPER) {
        await page.setViewportSize({ width: paper.width, height: 1000 });
        await settle(page);
        const cut = await page.evaluate(() => {
          const width = document.documentElement.clientWidth;
          const found: string[] = [];
          const over = document.documentElement.scrollWidth - width;
          if (over > 1) found.push(`the page is ${over}px too wide`);
          for (const el of document.querySelectorAll<HTMLElement>(".print-page *")) {
            if (!el.checkVisibility() || el.closest(".recharts-wrapper,.sr-only")) continue;
            const cs = getComputedStyle(el);
            if (["auto", "scroll", "hidden"].includes(cs.overflowX))
              if (el.scrollWidth - el.clientWidth > 1.5)
                found.push(`${el.tagName} cuts “${el.textContent!.trim().slice(0, 40)}”`);
          }
          // The application around the report is not part of the document.
          for (const el of document.querySelectorAll("header button, aside, .no-print"))
            if (el.checkVisibility()) found.push(`${el.tagName} is printed`);
          return found;
        });
        expect(cut, paper.id).toEqual([]);
        expect(await content(page), paper.id).toEqual(onScreen);
        // Only Chromium writes PDF files from a test.
        if (browserName === "chromium") {
          const pdf = await page.pdf({ format: paper.format, landscape: paper.landscape });
          expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
          const dir = path.join(OUT, "print", info.project.name);
          mkdirSync(dir, { recursive: true });
          writeFileSync(path.join(dir, `${screen.id}.${paper.id}.pdf`), pdf);
        }
      }
    } finally {
      await context.close();
    }
  });
