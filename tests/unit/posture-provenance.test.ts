import { describe, expect, it } from "vitest";
import type { PostureView } from "@/features/shared/insights";
import {
  POSTURE_METHOD,
  postureCoverageParts,
  postureProvenance,
} from "@/features/shared/posture-provenance";

/** F-103: wherever the score is shown it says what it is, how it is computed and what it covers. */

const view = (p: Partial<PostureView> = {}): PostureView => ({
  score: 82,
  assessed: 40,
  passed: 35,
  failed: 5,
  unknown: 10,
  notApplicable: 3,
  coverage: 0.8,
  acceptedCounted: 0,
  asOf: "2026-12-07T09:30:00.000Z",
  missingConnections: 0,
  ...p,
});

describe("posture provenance (F-103)", () => {
  it("names the method and that it is not Microsoft Secure Score", () => {
    expect(POSTURE_METHOD).toMatch(/CloudLedger posture score/);
    expect(POSTURE_METHOD).toMatch(/not Microsoft Secure Score/);
    expect(POSTURE_METHOD).toMatch(/critical 10, high 6, medium 3, low 1/);
  });

  it("states coverage, unknown, not-applicable and the evaluation time", () => {
    const text = postureProvenance(view());
    expect(text).toContain("40 of 50 applicable checks assessed (80%)");
    expect(text).toContain("10 unknown (evidence unavailable)");
    expect(text).toContain("3 not applicable");
    expect(text).toMatch(/as of 07 Dec 2026/);
    expect(text).not.toContain("connection");
    expect(text).not.toContain("accepted");
  });

  it("discloses connections without an assessment and credited acceptances", () => {
    const parts = postureCoverageParts(view({ missingConnections: 2, acceptedCounted: 1 }));
    expect(parts).toContain("2 connections not assessed yet");
    expect(parts).toContain("1 accepted finding counted as passing");
  });

  it("explains a missing score instead of showing a number", () => {
    const text = postureProvenance(
      view({ score: null, assessed: 0, passed: 0, failed: 0, unknown: 6, coverage: 0 }),
    );
    expect(text).toMatch(/Not assessed: no check produced a pass or fail result/);
    expect(text).toContain("0 of 6 applicable checks assessed (0%)");
    expect(postureProvenance(null)).toBe(POSTURE_METHOD);
  });

  it("omits zero counts without dropping the rest", () => {
    const parts = postureCoverageParts(
      view({ unknown: 0, notApplicable: 0, coverage: 1, asOf: null }),
    );
    expect(parts).toEqual(["40 of 40 applicable checks assessed (100%)"]);
  });
});
