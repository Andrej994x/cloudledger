import { describe, expect, it } from "vitest";
import { RG_QUERIES } from "@/lib/cloud/providers/azure/client";
import { parseDefenderClosedRow } from "@/lib/cloud/providers/azure/signals";

/**
 * F-12 (CBD-22): only Defender for Cloud's own Healthy status resolves a finding.
 * AssessmentStatusCode documents Healthy, Unhealthy and NotApplicable ("Assessment for this
 * resource did not happen"), so NotApplicable is not evidence of a fix.
 */
describe("Defender healthy-assessment evidence", () => {
  const id =
    "/subscriptions/s/resourceGroups/rg/providers/x/y/providers/Microsoft.Security/assessments/a";

  it("accepts Healthy in any case", () => {
    expect(parseDefenderClosedRow({ id, code: "Healthy" })).toEqual({
      externalId: id,
      status: "Healthy",
    });
    expect(parseDefenderClosedRow({ id, code: "healthy" })).toEqual({
      externalId: id,
      status: "Healthy",
    });
  });

  it("ignores NotApplicable, Unhealthy, unknown codes and malformed rows", () => {
    for (const code of ["NotApplicable", "Unhealthy", "Unknown", "", null, 1])
      expect(parseDefenderClosedRow({ id, code }), String(code)).toBeNull();
    expect(parseDefenderClosedRow({ code: "Healthy" })).toBeNull();
  });

  it("asks Resource Graph only for Healthy assessments", () => {
    expect(RG_QUERIES.defenderClosed).toMatch(/where code =~ 'Healthy'\n/);
    expect(RG_QUERIES.defenderClosed).not.toMatch(/NotApplicable/);
  });
});
