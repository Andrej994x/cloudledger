import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Documentation must not promise what nothing has verified (F-375, G-06). These guard the
 * corrected wording; they do not assert prices or provider terms.
 */

const FILES: string[] = [
  ...readdirSync("docs")
    .filter((f) => f.endsWith(".md") && f !== "PRODUCT_SPECIFICATION.md")
    .map((f) => `docs/${f}`),
  "README.md",
];
const DOCS = FILES.map((f) => [f, readFileSync(f, "utf8")] as const);

describe("documentation claims", () => {
  it("does not promise a zero hosting cost per demo visitor (F-375)", () => {
    for (const [file, text] of DOCS) {
      expect(text, file).not.toMatch(/no per-visitor cost/i);
      expect(text, file).not.toMatch(/zero cost per visitor/i);
      expect(text, file).not.toMatch(/Cost per visitor\s*\|\s*None/i);
    }
    expect(readFileSync("docs/DEPLOYMENT_READINESS.md", "utf8")).toMatch(
      /counts against the hosting plan/,
    );
  });
});
