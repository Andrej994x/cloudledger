import { describe, expect, it } from "vitest";
import {
  composeEvidence,
  evidenceBySource,
  hasSource,
  itemEvidence,
  savingsSourceOf,
  withAdvisorStatus,
} from "@/lib/domain/recommendation-sources";

/** CX-R3-03: each source's part of a stored recommendation, as `dedupeRecommendations` lays it out. */
describe("recommendation sources (CX-R3-03)", () => {
  it("reads sources from the row, falling back to the rule only when it has none", () => {
    expect(
      hasSource(
        { rule_id: "cost.unattached_disk", sources: ["advisor", "cloudledger"] },
        "advisor",
      ),
    ).toBe(true);
    expect(
      hasSource({ rule_id: "cost.unattached_disk", sources: ["cloudledger"] }, "advisor"),
    ).toBe(false);
    expect(hasSource({ rule_id: "advisor.cost", sources: [] }, "advisor")).toBe(true);
    expect(hasSource({ rule_id: "cost.unattached_disk", sources: null }, "cloudledger")).toBe(true);
    expect(hasSource({ rule_id: "advisor.cost", sources: ["unknown"] }, "cloudledger")).toBe(false);
  });

  it("splits a merged item's evidence by source and ignores item-level keys", () => {
    const evidence = {
      diskState: "Unattached",
      "advisor.impact": "Medium",
      savingsSource: "advisor",
      notReturnedSince: "2026-12-14T00:00:00Z",
    };
    expect(evidenceBySource(evidence, "cost.unattached_disk")).toEqual({
      cloudledger: { diskState: "Unattached" },
      advisor: { impact: "Medium" },
    });
    expect(itemEvidence(evidence)).toEqual({
      savingsSource: "advisor",
      notReturnedSince: "2026-12-14T00:00:00Z",
    });
  });

  it("an Advisor-first item stores Advisor's evidence unprefixed", () => {
    expect(evidenceBySource({ impact: "High" }, "advisor.cost")).toEqual({
      advisor: { impact: "High" },
    });
  });

  it("composes evidence in the same layout, round-tripping", () => {
    const parts = { cloudledger: { diskState: "Unattached" }, advisor: { impact: "Medium" } };
    const composed = composeEvidence(parts, "cost.unattached_disk", {
      savingsSource: undefined,
      notReturnedSince: "t",
    });
    expect(composed).toEqual({
      diskState: "Unattached",
      "advisor.impact": "Medium",
      notReturnedSince: "t",
    });
    expect(evidenceBySource(composed, "cost.unattached_disk")).toEqual(parts);
    expect(composeEvidence({ advisor: { impact: "Medium" } }, "advisor.cost")).toEqual({
      impact: "Medium",
    });
  });

  it("names the source of the stored savings: recorded, or the only source (CX-R4-04)", () => {
    const merged = { rule_id: "cost.unattached_disk", sources: ["advisor", "cloudledger"] };
    expect(savingsSourceOf({ ...merged, evidence: { savingsSource: "advisor" } })).toBe("advisor");
    expect(savingsSourceOf({ ...merged, evidence: {} })).toBeNull();
    expect(savingsSourceOf({ rule_id: "advisor.cost", sources: ["advisor"], evidence: {} })).toBe(
      "advisor",
    );
  });

  it("records Advisor's reported state in its part and clears the absence mark (CX-R4-02)", () => {
    const r = {
      rule_id: "cost.unattached_disk",
      sources: ["advisor", "cloudledger"],
      evidence: {
        diskState: "Unattached",
        "advisor.impact": "Medium",
        "advisor.advisorStatus": "Active",
        notReturnedSince: "t",
        savingsSource: "advisor",
      },
    };
    expect(withAdvisorStatus(r, "Completed")).toEqual({
      diskState: "Unattached",
      "advisor.impact": "Medium",
      "advisor.advisorStatus": "Completed",
      savingsSource: "advisor",
    });
    expect(
      withAdvisorStatus(
        { rule_id: "advisor.cost", sources: ["advisor"], evidence: {} },
        "Dismissed",
      ),
    ).toEqual({ advisorStatus: "Dismissed" });
  });
});
