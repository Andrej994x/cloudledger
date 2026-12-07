import { describe, expect, it } from "vitest";
import { reportParamsSchema, reportQueryString } from "@/features/reports/report-types";

/** F-404: report subscription, project and environment scopes. */

const C = "11111111-1111-4111-8111-111111111111";
const S = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";
const E = "44444444-4444-4444-8444-444444444444";
const base = { type: "security_posture", from: "2026-11-01", to: "2026-11-30" };

describe("report scope parameters", () => {
  it("accepts every scope combination and round-trips through the link", () => {
    for (const scope of [
      { client: null, environment: E },
      { client: C, subscription: S },
      { client: C, project: P },
      { client: C, subscription: S, project: P, environment: E },
    ]) {
      const parsed = reportParamsSchema.parse({ ...base, ...scope });
      const q = new URLSearchParams(reportQueryString(parsed));
      const again = reportParamsSchema.parse({
        type: q.get("type"),
        client: q.get("client"),
        subscription: q.get("subscription"),
        project: q.get("project"),
        environment: q.get("environment"),
        from: q.get("from"),
        to: q.get("to"),
      });
      expect(again).toEqual(parsed);
    }
  });

  it("treats absent refinements as not selected (older links keep working)", () => {
    expect(reportParamsSchema.parse({ ...base, client: C })).toMatchObject({
      subscription: null,
      project: null,
      environment: null,
    });
    expect(reportQueryString(reportParamsSchema.parse({ ...base, client: C }))).not.toMatch(
      /subscription|project|environment/,
    );
  });

  it("rejects a subscription or project without a client and malformed ids", () => {
    expect(reportParamsSchema.safeParse({ ...base, client: null, subscription: S }).success).toBe(
      false,
    );
    expect(reportParamsSchema.safeParse({ ...base, client: null, project: P }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...base, client: C, subscription: "x" }).success).toBe(
      false,
    );
    expect(
      reportParamsSchema.safeParse({ ...base, client: C, environment: "'; drop table" }).success,
    ).toBe(false);
  });
});
