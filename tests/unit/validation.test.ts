import { describe, expect, it } from "vitest";
import { budgetFormSchema, normalizeBudgetScope } from "@/lib/validation/budget";
import { classificationRuleSchema, clientFormSchema } from "@/lib/validation/estate";
import { reportParamsSchema, reportQueryString } from "@/features/reports/report-types";
import {
  dataSettingsSchema,
  inviteFormSchema,
  organizationFormSchema,
} from "@/lib/validation/settings";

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
  it.each(["0, invalid", "201", "50, 2.5", "-1", "abc", "Infinity"])(
    "reports %s at the visible thresholds field",
    (thresholds) => {
      const result = budgetFormSchema.safeParse({ ...base, thresholds });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues[0]).toMatchObject({
          path: ["thresholds"],
          message: "Enter whole percentages from 1 to 200.",
        });
    },
  );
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

describe("estate form schemas", () => {
  it("normalizes optional client fields and tags", () => {
    const v = clientFormSchema.parse({
      name: "  Acme  ",
      description: "",
      industry: "Retail",
      color: "#112233",
      contactName: "",
      contactEmail: "",
      contactPhone: "",
      website: "",
      tags: "gold, eu, gold, ",
      notes: "",
    });
    expect(v.name).toBe("Acme");
    expect(v.description).toBeNull();
    expect(v.contactEmail).toBeNull();
    expect(v.tags).toEqual(["gold", "eu"]);
  });

  it("rejects malformed client contact data", () => {
    const base = {
      name: "Acme",
      description: "",
      industry: "",
      color: "#112233",
      contactName: "",
      contactPhone: "",
      notes: "",
      tags: "",
    };
    expect(clientFormSchema.safeParse({ ...base, contactEmail: "nope", website: "" }).success).toBe(
      false,
    );
    expect(
      clientFormSchema.safeParse({ ...base, contactEmail: "", website: "ftp://x" }).success,
    ).toBe(false);
    expect(
      clientFormSchema.safeParse({ ...base, contactEmail: "", website: "", color: "red" }).success,
    ).toBe(false);
  });

  it("enforces classification rule invariants", () => {
    const base = {
      name: "Prod by tag",
      clientId: null,
      matchType: "tag" as const,
      matchKey: "env",
      matchValue: "prod",
      projectId: null,
      environmentId: "e1",
      priority: "10",
      enabled: true,
    };
    expect(classificationRuleSchema.parse(base).priority).toBe(10);
    expect(classificationRuleSchema.safeParse({ ...base, environmentId: null }).success).toBe(
      false,
    );
    expect(classificationRuleSchema.safeParse({ ...base, projectId: "p1" }).success).toBe(false);
    expect(classificationRuleSchema.safeParse({ ...base, matchKey: "" }).success).toBe(false);
    expect(
      classificationRuleSchema.safeParse({ ...base, matchType: "resource_group", matchKey: "" })
        .success,
    ).toBe(true);
  });
});

describe("report parameters", () => {
  const ok = { type: "monthly_cost", client: null, from: "2026-11-01", to: "2026-11-30" };
  it("accepts a valid request and round-trips through the query string", () => {
    const p = reportParamsSchema.parse(ok);
    const back = new URLSearchParams(reportQueryString(p));
    expect(back.get("type")).toBe("monthly_cost");
    expect(back.has("client")).toBe(false);
  });
  it("rejects unknown types, bad dates, inverted and over-long ranges", () => {
    expect(reportParamsSchema.safeParse({ ...ok, type: "everything" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, from: "2026-13-01x" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, from: "2026-12-01" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, from: "2024-01-01" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, client: "not-a-uuid" }).success).toBe(false);
  });
});

describe("settings schemas", () => {
  it("normalizes organization fields and rejects unknown time zones", () => {
    const v = organizationFormSchema.parse({
      name: " Atlas ",
      type: "msp",
      defaultCurrency: "eur",
      timezone: "Europe/Berlin",
    });
    expect(v).toMatchObject({ name: "Atlas", defaultCurrency: "EUR" });
    expect(organizationFormSchema.safeParse({ ...v, timezone: "Mars/Olympus_Mons" }).success).toBe(
      false,
    );
  });

  it("keeps the stale threshold above the sync interval", () => {
    const base = {
      syncIntervalHours: "24",
      staleAfterHours: "48",
      credentialAlertDays: "30",
      identityHistoryDays: "90",
      metricsDays: "30",
      changesDays: "180",
      syncEventsDays: "30",
      notificationsDays: "90",
    };
    expect(dataSettingsSchema.parse(base).staleAfterHours).toBe(48);
    expect(dataSettingsSchema.safeParse({ ...base, staleAfterHours: "12" }).success).toBe(false);
    expect(dataSettingsSchema.safeParse({ ...base, metricsDays: "1" }).success).toBe(false);
    // GR-06: above the fixed 7-day notice, at most 180 days, as the database accepts.
    for (const [days, ok] of [
      ["7", false],
      ["8", true],
      ["180", true],
      ["181", false],
      ["", false],
    ] as const)
      expect(
        dataSettingsSchema.safeParse({ ...base, credentialAlertDays: days }).success,
        days,
      ).toBe(ok);
  });

  it("keeps the history of directories between 30 and 365 days (F-01)", () => {
    const base = {
      syncIntervalHours: "24",
      staleAfterHours: "48",
      credentialAlertDays: "30",
      metricsDays: "30",
      changesDays: "180",
      syncEventsDays: "30",
      notificationsDays: "90",
    };
    for (const [days, ok] of [
      ["29", false],
      ["30", true],
      ["90", true],
      ["365", true],
      ["366", false],
    ] as const)
      expect(
        dataSettingsSchema.safeParse({ ...base, identityHistoryDays: days }).success,
        days,
      ).toBe(ok);
  });

  it("requires clients for restricted invitations", () => {
    const base = { email: "A@Example.com ", role: "viewer", clientAccess: "all", clientIds: [] };
    expect(inviteFormSchema.parse(base).email).toBe("a@example.com");
    expect(inviteFormSchema.safeParse({ ...base, clientAccess: "restricted" }).success).toBe(false);
    expect(inviteFormSchema.safeParse({ ...base, role: "superuser" }).success).toBe(false);
  });
});

describe("auth schemas", () => {
  it("enforces the password policy", async () => {
    const { passwordSchema } = await import("@/lib/validation/auth");
    expect(passwordSchema.safeParse("short1A").success).toBe(false);
    expect(passwordSchema.safeParse("alllowercase1").success).toBe(false);
    expect(passwordSchema.safeParse("NoDigitsHere").success).toBe(false);
    expect(passwordSchema.safeParse("TEST_ONLY_Valid_Passw0rd").success).toBe(true);
  });

  it("normalizes email and checks password confirmation", async () => {
    const { signupSchema, resetPasswordSchema } = await import("@/lib/validation/auth");
    const s = signupSchema.parse({
      fullName: " Ana ",
      email: " Ana@Example.COM ",
      password: "TEST_ONLY_Valid_Passw0rd",
      confirm: "TEST_ONLY_Valid_Passw0rd",
      acceptTerms: true,
    });
    expect(s).toMatchObject({ fullName: "Ana", email: "ana@example.com" });
    const r = resetPasswordSchema.safeParse({
      password: "TEST_ONLY_Valid_Passw0rd",
      confirm: "TEST_ONLY_Other_Passw0rd",
    });
    expect(r.success).toBe(false);
  });
});
