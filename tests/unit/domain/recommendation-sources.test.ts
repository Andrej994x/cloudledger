import { describe, expect, it } from "vitest";
import {
  composeEvidence,
  evidenceBySource,
  hasSource,
  itemEvidence,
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
});
