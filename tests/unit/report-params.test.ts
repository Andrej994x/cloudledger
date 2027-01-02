import { describe, expect, it } from "vitest";
import {
  reportParamsSchema,
  reportQueryString,
  reportScopeKey,
  reportRange,
  reportPeriod,
  reportExportSuffix,
} from "@/features/reports/report-types";

/** F-404: report subscription, project and environment scopes. */

const C = "11111111-1111-4111-8111-111111111111";
const S = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";
const E = "44444444-4444-4444-8444-444444444444";
const base = { type: "security_posture", from: "2026-11-01", to: "2026-11-30" };

describe("report scope parameters", () => {
  it("keeps conditional lookup lists separate for each dimension and client", () => {
    const key = (scope: object) =>
      reportScopeKey(reportParamsSchema.parse({ ...base, client: C, ...scope }));
    const keys = [
      { project: P },
      { project: P, environment: E },
      { environment: E },
      { subscription: S },
      { subscription: S, project: P },
      { project: P, client: S },
    ].map((s) => JSON.stringify(key(s)));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it.each(["client_infrastructure", "governance", "security_posture", "optimization"] as const)(
    "uses request-day bounds for %s even from a legacy link",
    (type) => {
      const p = reportParamsSchema.parse({ ...base, type, client: C });
      expect(reportRange(type, p, "2026-12-18")).toEqual({ from: "2026-12-18", to: "2026-12-18" });
      expect(reportPeriod(type, p.from, p.to)).toBe("Current state");
      expect(reportExportSuffix(p)).toBe("current-state");
    },
  );
  it("an old link of the identity report covers whole directories, whatever it names", () => {
    const p = reportParamsSchema.parse({
      ...base,
      type: "identity",
      client: C,
      subscription: S,
      project: P,
      environment: E,
    });
    expect(p).toMatchObject({ client: C, subscription: null, project: null, environment: null });
  });
  it("a directory belongs to the identity report alone, and stays in its link (H-09)", () => {
    const one = reportParamsSchema.parse({ ...base, type: "identity", client: C, directory: S });
    expect(one.directory).toBe(S);
    expect(reportQueryString(one)).toContain(`directory=${S}`);
    const other = reportParamsSchema.parse({
      ...base,
      type: "executive",
      client: null,
      directory: S,
    }).directory;
    expect(other).toBeNull();
  });
  it("retains selected dates for period reports", () => {
    const p = reportParamsSchema.parse({ ...base, type: "monthly_cost", client: C });
    expect(reportRange(p.type, p, "2026-12-18")).toMatchObject({ from: base.from, to: base.to });
    expect(reportPeriod(p.type, p.from, p.to)).toBe("01 Nov 2026 – 30 Nov 2026");
    expect(reportExportSuffix(p)).toBe("2026-11-01-2026-11-30");
  });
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
