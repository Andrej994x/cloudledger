import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RecommendationBasisSection } from "@/features/recommendations/recommendation-basis";
import { recommendationBasis, ruleBasis } from "@/lib/domain/recommendation-basis";
import { RECOMMENDATION_RULES } from "@/lib/domain/recommendations";

/** F-08 / CX-VREM4-04: every shown recommendation states its basis. */
describe("recommendation basis", () => {
  const ruleIds = [...RECOMMENDATION_RULES.inventory, ...RECOMMENDATION_RULES.metrics];

  it("covers every CloudLedger rule, with a verified Microsoft source or an explicit non-Microsoft origin", () => {
    for (const id of ruleIds) {
      const b = ruleBasis(id);
      expect(b, id).toBeDefined();
      if (b!.kind === "microsoft_guidance") {
        expect(b!.sources.length, id).toBeGreaterThan(0);
        for (const s of b!.sources) expect(s.url, id).toMatch(/^https:\/\/learn\.microsoft\.com\//);
        expect(b!.verifiedOn, id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      } else {
        // Organization policy and CloudLedger notices claim no Microsoft source.
        expect(b!.sources, id).toEqual([]);
        expect(b!.statement, id).toMatch(
          /not an Azure or Microsoft requirement|No Microsoft recommendation applies/,
        );
      }
    }
  });

  it("labels governance items as organization policy", () => {
    expect(ruleBasis("governance.missing_required_tag")?.kind).toBe("organization_policy");
    expect(ruleBasis("governance.missing_budget")?.kind).toBe("organization_policy");
  });

  it("gives a merged item one basis per source", () => {
    const kinds = recommendationBasis({
      ruleId: "cost.underutilized_vm",
      sources: ["advisor", "cloudledger"],
    }).map((b) => b.kind);
    expect(kinds).toEqual(["microsoft_guidance", "provider"]);
    expect(
      recommendationBasis({ ruleId: "advisor.cost", sources: ["advisor"] }).map((b) => b.kind),
    ).toEqual(["provider"]);
  });

  it("never shows an item without a basis: unknown rules and sources are marked unrecorded", () => {
    expect(
      recommendationBasis({ ruleId: "cost.future_rule", sources: ["cloudledger"] }).map(
        (b) => b.kind,
      ),
    ).toEqual(["unrecorded"]);
    expect(
      recommendationBasis({ ruleId: "x", sources: ["someprovider"] }).map((b) => b.statement),
    ).toEqual([expect.stringMatching(/No basis is recorded .*someprovider.*unverified/)]);
  });

  it("separates Advisor's shutdown and resize signals (CX-VREM-R-03)", () => {
    const text = ruleBasis("cost.underutilized_vm")!.statement;
    expect(text).toMatch(/shutting down .*CPU and outbound network; memory is not used/);
    expect(text).toMatch(/resizing .*CPU, memory and outbound network/);
  });

  it("renders the sources, the verification date and how CloudLedger differs", () => {
    render(<RecommendationBasisSection rec={{ ruleId: "cost.underutilized_vm", sources: [] }} />);
    expect(
      screen.getByRole("heading", { name: "Basis for this recommendation" }),
    ).toBeInTheDocument();
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute(
      "href",
      "https://learn.microsoft.com/en-us/azure/advisor/advisor-cost-recommendations",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/Source verified 13 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText(/daily CPU only/)).toBeInTheDocument();
  });

  it("states that an organization policy is not a Microsoft requirement and links nothing", () => {
    render(
      <RecommendationBasisSection
        rec={{ ruleId: "governance.missing_required_tag", sources: ["cloudledger"] }}
      />,
    );
    expect(screen.getByText(/not an Azure or Microsoft requirement/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
