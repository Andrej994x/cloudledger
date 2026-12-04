import { describe, expect, it } from "vitest";
import { budgetFormSchema, normalizeBudgetScope } from "@/lib/validation/budget";

const base = {
  name: "Production",
  scopeType: "client" as const,
  clientId: "c1",
  subscriptionId: null,
  projectId: null,
  environmentId: null,
  amount: "1500",
  currency: "EUR",
  period: "monthly" as const,
  thresholds: "50, 80 100",
  active: true,
};

describe("budgetFormSchema", () => {
  it("parses amounts and threshold lists", () => {
    const v = budgetFormSchema.parse(base);
    expect(v.amount).toBe(1500);
    expect(v.thresholds).toEqual([50, 80, 100]);
  });

  it("requires the ids demanded by the scope", () => {
    const r = budgetFormSchema.safeParse({ ...base, scopeType: "project" });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain("projectId");
  });

  it("rejects invalid currencies, amounts and thresholds", () => {
    expect(budgetFormSchema.safeParse({ ...base, currency: "eur" }).success).toBe(false);
    expect(budgetFormSchema.safeParse({ ...base, amount: "0" }).success).toBe(false);
    expect(budgetFormSchema.safeParse({ ...base, thresholds: "250" }).success).toBe(false);
    expect(budgetFormSchema.safeParse({ ...base, thresholds: "" }).success).toBe(false);
  });

  it("normalizes ids that do not belong to the scope", () => {
    const v = normalizeBudgetScope(
      budgetFormSchema.parse({ ...base, scopeType: "organization", subscriptionId: "s1" }),
    );
    expect(v.clientId).toBeNull();
    expect(v.subscriptionId).toBeNull();
  });
});
