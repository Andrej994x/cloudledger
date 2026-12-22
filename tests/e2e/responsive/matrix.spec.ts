import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { openScreen, settle } from "./open-screen";
import { probe, type Probe } from "./probe";
import { SELECTED_SCREENS } from "./screens";
import { VIEWPORTS, type Viewport } from "./viewports";
import { storageFor } from "./workspaces";

/**
 * Every screen at every viewport (C7.1). A screen is loaded once with a touch device and once
 * with a mouse, then resized through the viewports of that group, which also covers resizing
 * and rotating a page that is already open. CI runs the representative viewports;
 * `pnpm test:responsive` runs all of them.
 */

const OUT = process.env.RESPONSIVE_OUT ?? path.join("test-results", "responsive");
const SHOTS = new Set((process.env.RESPONSIVE_SHOTS ?? "").split(",").filter(Boolean));
/** Records problems without failing, for a baseline of an unfixed build. */
const RECORD_ONLY = process.env.RESPONSIVE_RECORD === "1";

/** Limits a run to some screens, for example `RESPONSIVE_SCREENS=^demo-map`. */
const ONLY = new RegExp(process.env.RESPONSIVE_SCREENS ?? "");

interface Row extends Probe {
  viewport: string;
}

// The default configuration runs the tests of one file in order; these do not depend on each other.
test.describe.configure({ mode: "parallel" });

for (const touch of [true, false]) {
  const viewports: Viewport[] = VIEWPORTS.filter((v) => v.touch === touch);
  for (const screen of SELECTED_SCREENS.filter((x) => ONLY.test(x.id))) {
    test(`${screen.id} fits ${touch ? "touch" : "mouse"} viewports`, async ({
      browser,
      baseURL,
      browserName,
    }, info) => {
      test.setTimeout(180_000);
      const context = await browser.newContext({
        baseURL,
        storageState: await storageFor(browser, baseURL!, screen.access),
        viewport: { width: viewports[0]!.width, height: viewports[0]!.height },
        reducedMotion: "reduce",
        hasTouch: touch,
        // Firefox has no mobile emulation; its touch viewports are plain narrow windows.
        ...(browserName !== "firefox" && { isMobile: touch }),
        deviceScaleFactor: touch ? 2 : 1,
      });
      const rows: Row[] = [];
      try {
        const page = await context.newPage();
        await openScreen(page, screen);
        for (const v of viewports) {
          await page.setViewportSize({ width: v.width, height: v.height });
          await settle(page);
          rows.push({ viewport: v.id, ...(await probe(page, touch)) });
          if (SHOTS.has(v.id)) {
            const dir = path.join(OUT, "screenshots", info.project.name, v.id);
            mkdirSync(dir, { recursive: true });
            await page.screenshot({
              path: path.join(dir, `${screen.id}.jpg`),
              type: "jpeg",
              quality: 60,
              fullPage: true,
            });
          }
        }
      } finally {
        await context.close();
      }
      const dir = path.join(OUT, "results", info.project.name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, `${screen.id}.${touch ? "touch" : "mouse"}.json`),
        JSON.stringify({
          screen: screen.id,
          route: screen.route,
          access: screen.access,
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
