import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderRuleCatalog } from "@/lib/domain/security-rule-catalog";
import { SECURITY_RULES } from "@/lib/domain/security-rules";

/** F-08: the per-rule catalog is generated from the rules and must be current. */

const FILE = "docs/SECURITY_RULES.md";

describe("security rule catalog (F-08)", () => {
  it("documents every rule with official sources, evidence and a verification date", () => {
    expect(SECURITY_RULES).toHaveLength(20);
    for (const r of SECURITY_RULES) {
      expect(r.sources.length, r.id).toBeGreaterThan(0);
      // Microsoft Learn, or Microsoft's built-in Azure Policy definitions.
      for (const s of r.sources)
        expect(s.url, r.id).toMatch(
          /^https:\/\/(learn\.microsoft\.com\/|github\.com\/Azure\/azure-policy\/)/,
        );
      expect(r.verifiedOn, r.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const field of ["evidence", "applicability", "exceptions", "severityRationale"] as const)
        expect(r[field].length, `${r.id}.${field}`).toBeGreaterThan(15);
    }
  });

  it("docs/SECURITY_RULES.md matches the rule definitions", () => {
    const expected = renderRuleCatalog();
    if (process.env.UPDATE_RULE_CATALOG) writeFileSync(FILE, expected);
    expect(readFileSync(FILE, "utf8").replace(/\r\n/g, "\n")).toBe(expected);
  });
});
