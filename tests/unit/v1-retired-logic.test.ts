import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateDemoDataset } from "@/lib/demo";

// V1 product contract (PC-1, OD-C03-02/03/04/06/07/09): CloudLedger produces no security verdict,
// posture score, recommendation rule, forecast or anomaly. Deleting the code does not by itself
// prove the behaviour is gone, so these checks keep it from returning, the demo included.

const RETIRED_FILES = [
  "src/lib/domain/security-rules.ts",
  "src/lib/domain/security-rule-catalog.ts",
  "src/lib/domain/recommendations.ts",
  "src/lib/domain/recommendation-sources.ts",
  "src/lib/domain/recommendation-basis.ts",
  "src/lib/cloud/providers/azure/security-evidence.ts",
  "src/features/shared/posture-provenance.ts",
  "src/features/security/rule-basis.tsx",
  "src/features/recommendations/recommendation-basis.tsx",
];

// Names exported by the retired engines; none may be defined or used again.
const RETIRED_NAMES =
  /\b(SECURITY_RULES|evaluateResources|findingDedupeKey|RECOMMENDATION_RULES|RESOURCE_SET_RULES|CPU_EVIDENCE_RULES|recommendationOrigin|forecastMonthEnd|detectAnomalies|postureScore)\b/;
const RETIRED_IMPORTS =
  /from\s+["'][^"']*\/(security-rules|security-rule-catalog|recommendation-sources|recommendation-basis|security-evidence|posture-provenance|rule-basis)["']/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx|mjs)$/.test(name) ? [p.replaceAll("\\", "/")] : [];
  });
}

describe("V1 retired logic", () => {
  it("the retired engines are not in the source tree", () => {
    expect(RETIRED_FILES.filter((f) => existsSync(f))).toEqual([]);
  });

  it("no source defines, imports or calls a retired engine", () => {
    const offenders = [...files("src"), ...files("scripts")].filter((p) => {
      const text = readFileSync(p, "utf8");
      return RETIRED_NAMES.test(text) || RETIRED_IMPORTS.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("the guards would catch a reintroduction", () => {
    expect(RETIRED_NAMES.test("const f = forecastMonthEnd(series);")).toBe(true);
    expect(RETIRED_IMPORTS.test('import { x } from "@/lib/domain/security-rules";')).toBe(true);
  });

  describe("the public demo shows Microsoft records only", () => {
    const d = generateDemoDataset(new Date("2026-12-04T10:30:00Z"));

    it("every current security finding is a Microsoft Defender for Cloud record", () => {
      expect(d.findings.length).toBeGreaterThan(0);
      expect(d.findings.filter((f) => f.source !== "defender" && f.isCurrent)).toEqual([]);
    });

    it("every current recommendation is an Azure Advisor record; earlier ones are archived", () => {
      const advisor = (r: (typeof d.recommendations)[number]) =>
        r.sources.length === 1 && r.sources[0] === "advisor";
      expect(d.recommendations.filter((r) => r.isCurrent && advisor(r)).length).toBeGreaterThan(0);
      for (const r of d.recommendations.filter((x) => !advisor(x))) {
        expect(r.isCurrent).toBe(false);
        expect(r.retiredAt).not.toBeNull();
        expect(r.retiredReason).not.toBeNull();
      }
    });

    it("no anomaly notification and no budget forecast", () => {
      expect(d.notifications.filter((n) => n.category === "cost_anomaly")).toEqual([]);
      expect(d.budgetAlerts.filter((a) => a.forecastAmount != null)).toEqual([]);
    });
  });
});
