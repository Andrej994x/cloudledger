import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_NAV_ITEMS as modules } from "@/components/layout/nav-config";
import { SCREENS } from "../e2e/responsive/screens";

/**
 * The responsive suite measures the screens listed in `tests/e2e/responsive/screens.ts` (C7.1).
 * A new page without an entry there would never be looked at on a phone.
 */

const APP = path.join("src", "app");

/** Next.js page routes without route groups: `(auth)/login/page.tsx` → `/login`. */
function pages(dir = APP): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return pages(file);
    if (e.name !== "page.tsx") return [];
    const route = path
      .relative(APP, dir)
      .split(path.sep)
      .filter((p) => p && !/^\(.*\)$/.test(p))
      .join("/");
    return [`/${route}`];
  });
}

describe("responsive coverage", () => {
  const covered = new Set(SCREENS.map((s) => s.route));

  it("has a screen for every page of the application", () => {
    expect(pages().filter((p) => !covered.has(p))).toEqual([]);
  });

  it("names only pages that exist", () => {
    const known = new Set([...pages(), "/not-found"]);
    expect([...covered].filter((r) => !known.has(r))).toEqual([]);
  });

  it("covers each of the 18 modules in the demo, with much data, without data and restricted", () => {
    expect(modules).toHaveLength(18);
    for (const access of ["demo", "dense", "sparse", "viewer"] as const) {
      const routes = new Set(SCREENS.filter((s) => s.access === access).map((s) => s.route));
      const base = access === "demo" ? "/demo" : "/app";
      const missing = modules.filter((m) => !routes.has(`${base}${m.path}`)).map((m) => m.label);
      expect(missing, access).toEqual([]);
    }
  });

  it("uses each screen id once", () => {
    const ids = SCREENS.map((s) => s.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});
