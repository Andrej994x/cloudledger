import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// docs/PUBLIC_SITE.md: what the public website may not say. Reads the sources, so a claim cannot
// come back through a section, the metadata, the social preview or the demo banner.
const ROOT = join(__dirname, "../..");
const LANDING = "src/features/landing";
const FILES = [
  ...readdirSync(join(ROOT, LANDING)).map((f) => `${LANDING}/${f}`),
  "src/app/page.tsx",
  "src/app/layout.tsx",
  "src/app/security/page.tsx",
  "src/app/opengraph-image.tsx",
  "src/features/demo/demo-banner.tsx",
];

const FORBIDDEN: [string, RegExp][] = [
  ["links to or names the source code", /github|open[- ]source|source code|\bMIT\b/i],
  ["advertises tools and tests", /\b(supabase|postgres\w*|playwright|vitest|tailwind)\b/i],
  ["names a provider that is not planned", /digital\s?ocean|hetzner/i],
  ["promises live data", /real[- ]time|instant(ly)?\b/i],
  ["promises an outcome", /guarantee|unhackable|bank-grade|enterprise-grade|\d%\s+uptime/i],
  [
    "claims compliance",
    /(iso|gdpr|soc ?2|asvs)[\w\s/-]{0,20}(certified|compliant)|fully compliant/i,
  ],
];

describe("public website claims", () => {
  for (const file of FILES)
    it(`${file} keeps to the content rules`, () => {
      const text = readFileSync(join(ROOT, file), "utf8");
      const found = FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(
        ([rule, pattern]) => `${rule}: "${pattern.exec(text)?.[0]}"`,
      );
      expect(found).toEqual([]);
    });

  it("mentions certificates only to say that there are none", () => {
    for (const file of FILES) {
      const lines = readFileSync(join(ROOT, file), "utf8")
        .split("\n")
        .filter((l) => /ISO\/IEC|SOC 2/.test(l));
      for (const line of lines) expect(line).toContain("holds no security certification");
    }
  });
});
