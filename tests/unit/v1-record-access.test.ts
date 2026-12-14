import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * V1 product contract (CBD-28, design §4.2): Microsoft records are read only through the
 * repository's `view` filter, so every count and list uses the same definition of "current",
 * "closed in Microsoft", "not returned" and "archived". Only the repository and the
 * synchronization engine query `security_findings` and `recommendations` directly.
 */

const ALLOWED = new Set(["src/lib/data/live-repository.ts", "src/lib/sync/engine.ts"]);
const DIRECT = /\.from\(\s*["'`](security_findings|recommendations)["'`]\s*\)/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mjs)$/.test(name) ? [path.replaceAll("\\", "/")] : [];
  });
}

describe("V1 record access", () => {
  it("only the repository and the engine query findings and recommendations directly", () => {
    const offenders = [...sources("src"), ...sources("scripts")].filter(
      (p) => !ALLOWED.has(p) && DIRECT.test(readFileSync(p, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the guard would catch a direct query", () => {
    expect(DIRECT.test('db.from("recommendations").select("*")')).toBe(true);
    expect(DIRECT.test("db.from('security_findings')")).toBe(true);
  });
});
