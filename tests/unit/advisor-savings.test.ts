import { afterEach, describe, expect, it, vi } from "vitest";
import { AzureReadClient } from "@/lib/cloud/providers/azure/client";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { parseAdvisorRow } from "@/lib/cloud/providers/azure/signals";
import {
  ArmTransport,
  exactJsonSupported,
  INEXACT_NUMBER,
  parseJsonExact,
} from "@/lib/cloud/providers/azure/transport";
import { advisorIdentity, advisorIdentityKey } from "@/lib/domain/advisor-identity";
import { advisorCategoryOf, advisorRuleId } from "@/lib/domain/advisor";
import {
  checkPositiveDecimal,
  compareDecimal,
  formatExactCurrency,
  plainDecimal,
} from "@/lib/domain/decimal";

/**
 * V1 product contract, Azure Advisor (CBD-28, CBD-28a): values as returned, nothing defaulted;
 * savings estimates captured, validated and shown exactly, individually.
 */

const SUB = "00000000-0000-4000-8000-000000000001";
const ID = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/Microsoft.Advisor/recommendations/abc`;

const row = (ext: Record<string, unknown>, props: Record<string, unknown> = {}) => ({
  id: ID,
  properties: {
    category: "Cost",
    impact: "High",
    recommendationStatus: "New",
    shortDescription: { problem: "Right-size", solution: "Resize" },
    extendedProperties: ext,
    ...props,
  },
});

afterEach(() => vi.restoreAllMocks());

describe("exact capture of savings values (N8)", () => {
  it("keeps a number's source text and a string as returned", () => {
    const body = `{"data":[{"properties":{"extendedProperties":{
      "savingsAmount": 12345678901234567890.123456789,
      "annualSavingsAmount": "1.5e-7",
      "other": 0.1000000000000000000001}}}]}`;
    const out = parseJsonExact(body, ["savingsAmount", "annualSavingsAmount"]) as {
      data: { properties: { extendedProperties: Record<string, unknown> } }[];
    };
    const ext = out.data[0]!.properties.extendedProperties;
    expect(ext.savingsAmount).toBe("12345678901234567890.123456789");
    expect(ext.annualSavingsAmount).toBe("1.5e-7");
    // Every other value parses as usual.
    expect(ext.other).toBe(0.1);
  });

  it("this runtime supports source-text access (Node 22)", () => {
    expect(exactJsonSupported()).toBe(true);
  });

  it("without source-text access, the value is unavailable, never approximated", () => {
    const original = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation((text: string, reviver?: unknown) =>
      original(
        text,
        typeof reviver === "function"
          ? function (this: unknown, k: string, v: unknown) {
              return (reviver as (k: string, v: unknown) => unknown).call(this, k, v);
            }
          : undefined,
      ),
    );
    expect(exactJsonSupported()).toBe(false);
    const ext = (
      parseJsonExact('{"savingsAmount": 12.5}', ["savingsAmount"]) as {
        savingsAmount: unknown;
      }
    ).savingsAmount;
    expect(ext).toBe(INEXACT_NUMBER);
    const sig = parseAdvisorRow(row({ savingsAmount: ext, savingsCurrency: "USD" }))!;
    expect(sig.savingsAmount).toBeNull();
    expect(sig.savingsUnusable).toEqual([
      { field: "savingsAmount", source: "", reason: "exact capture not supported by this runtime" },
    ]);
  });
});

describe("exact capture through the Advisor reader", () => {
  it("delivers a JSON number's exact text from the HTTP response to the signal", async () => {
    const body = `{"data":[{"id":"${ID}","properties":{"category":"Cost","shortDescription":{"problem":"p"},"extendedProperties":{"savingsAmount":12345678901234567890.12,"annualSavingsAmount":2E+3,"savingsCurrency":"USD"}}}],"totalRecords":1}`;
    const fetchImpl = vi.fn(
      async () =>
        new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
    );
    const provider = new AzureProvider(
      new AzureReadClient(new ArmTransport(async () => "token", { fetch: fetchImpl })),
    );
    const out = await provider.readRecommendations([SUB]);
    expect(out.rows[0]).toMatchObject({
      savingsAmount: "12345678901234567890.12",
      annualSavingsAmount: "2E+3",
      savingsCurrency: "USD",
    });
  });
});

describe("savings validation (N7, N12)", () => {
  it.each([
    ["12.5", true],
    ["+0.01", true],
    ["1.5e-7", true],
    ["2E+3", true],
    [".5", true],
    ["5.", true],
    ["0.0000000000000000001234567890123456789", true],
  ])("accepts %s", (text, ok) => expect(checkPositiveDecimal(text).ok).toBe(ok));

  it.each([
    ["0", "not a positive amount"],
    ["0.000", "not a positive amount"],
    // N12: the significand decides, not the exponent digits.
    ["0e5", "not a positive amount"],
    ["-3", "not a positive amount"],
    ["", "not a decimal number"],
    ["12,5", "not a decimal number"],
    ["NaN", "not a decimal number"],
    ["0x10", "not a decimal number"],
    [`1${"0".repeat(1000)}`, "exceeds the supported size"],
    ["1e1001", "exceeds the supported size"],
  ])("rejects %s (%s)", (text, reason) =>
    expect(checkPositiveDecimal(text)).toEqual({ ok: false, reason }),
  );
});

describe("exact comparison and display", () => {
  it("compares decimal texts exactly", () => {
    expect(compareDecimal("12345678901234567890.1", "12345678901234567890.01")).toBeGreaterThan(0);
    expect(compareDecimal("1.5e-7", "0.00000015")).toBe(0);
    expect(compareDecimal("2E+3", "1999.999999999999999999")).toBeGreaterThan(0);
    expect(compareDecimal("0.0049", "0.005")).toBeLessThan(0);
  });

  it("converts exponent notation to plain decimals exactly", () => {
    expect(plainDecimal("1.5e-7")).toBe("0.00000015");
    expect(plainDecimal("2E+3")).toBe("2000");
    expect(plainDecimal("12345678901234567890.123456789")).toBe("12345678901234567890.123456789");
  });

  it("rounds half-up for display only and never shows a positive value as 0", () => {
    expect(formatExactCurrency("0.01", "USD")).toBe("$0.01");
    expect(formatExactCurrency("0.005", "USD")).toBe("< $0.01");
    expect(formatExactCurrency("0.0049", "USD")).toBe("< $0.01");
    expect(formatExactCurrency("0.015", "USD")).toBe("$0.02");
    expect(formatExactCurrency("0.0149", "USD")).toBe("$0.01");
    expect(formatExactCurrency("1.5e-7", "EUR")).toBe("< €0.01");
    expect(formatExactCurrency("12345678901234567890.125", "USD")).toBe(
      "$12,345,678,901,234,567,890.13",
    );
  });
});

describe("Advisor parser: nothing defaulted (V1 product contract)", () => {
  it("keeps Microsoft's values and both savings fields individually", () => {
    const sig = parseAdvisorRow(
      row({ savingsAmount: "182.40", annualSavingsAmount: "2188.80", savingsCurrency: "EUR" }),
    )!;
    expect(sig).toMatchObject({
      impact: "High",
      status: "New",
      category: "Cost",
      problem: "Right-size",
      solution: "Resize",
      savingsAmount: "182.40",
      annualSavingsAmount: "2188.80",
      savingsCurrency: "EUR",
      savingsUnusable: [],
    });
    expect(sig.savingsReturned).toEqual([
      { field: "savingsAmount", source: "182.40", currency: "EUR" },
      { field: "annualSavingsAmount", source: "2188.80", currency: "EUR" },
    ]);
  });

  it("an annual-only estimate stays annual-only", () => {
    const sig = parseAdvisorRow(row({ annualSavingsAmount: "1210.5", savingsCurrency: "USD" }))!;
    expect([sig.savingsAmount, sig.annualSavingsAmount]).toEqual([null, "1210.5"]);
  });

  it("missing impact, solution, category and status are null, not defaults", () => {
    const sig = parseAdvisorRow({
      id: ID,
      properties: { shortDescription: { problem: "P" }, impact: "Critical" },
    })!;
    expect(sig).toMatchObject({
      impact: null,
      solution: null,
      category: null,
      status: null,
      savingsAmount: null,
      savingsCurrency: null,
    });
    expect(sig.raw.impact).toBe("Critical");
  });

  it("an amount without a usable currency is kept as evidence, not as a value", () => {
    for (const currency of [undefined, "usd", "US$", 840]) {
      const sig = parseAdvisorRow(row({ savingsAmount: "10", savingsCurrency: currency }))!;
      expect(sig.savingsAmount).toBeNull();
      expect(sig.savingsCurrency).toBeNull();
      expect(sig.savingsUnusable[0]).toMatchObject({ field: "savingsAmount", source: "10" });
      expect(sig.savingsUnusable[0]!.reason).toMatch(/without a usable currency/);
    }
  });

  it("negative, zero and malformed amounts are unavailable with a reason", () => {
    const sig = parseAdvisorRow(
      row({ savingsAmount: "-5", annualSavingsAmount: "abc", savingsCurrency: "USD" }),
    )!;
    expect(sig.savingsAmount).toBeNull();
    expect(sig.annualSavingsAmount).toBeNull();
    expect(sig.savingsCurrency).toBeNull();
    expect(sig.savingsUnusable.map((u) => u.reason)).toEqual([
      "not a positive amount",
      "not a decimal number",
    ]);
  });

  it("a plain JavaScript number did not come through the exact reader and is not used", () => {
    const sig = parseAdvisorRow(row({ savingsAmount: 12.5, savingsCurrency: "USD" }))!;
    expect(sig.savingsAmount).toBeNull();
    expect(sig.savingsUnusable[0]!.reason).toBe("not captured exactly");
  });

  it("files categories under documented values only", () => {
    expect(advisorCategoryOf("HighAvailability")).toBe("reliability");
    expect(advisorCategoryOf("operationalexcellence")).toBe("operational");
    expect(advisorCategoryOf("Sustainability")).toBeNull();
    expect(advisorCategoryOf(null)).toBeNull();
    expect(advisorRuleId(null)).toBe("advisor.unknown");
    expect(advisorRuleId("Cost")).toBe("advisor.cost");
  });
});

describe("Advisor identity (CX-R2-04)", () => {
  it("is the lower-cased Advisor id under its own subscription only", () => {
    expect(advisorIdentity(ID, SUB.toUpperCase())).toBe(ID.toLowerCase());
    expect(advisorIdentity(ID, "00000000-0000-4000-8000-000000000002")).toBeNull();
    expect(
      advisorIdentity(`/subscriptions/${SUB}/providers/Microsoft.Security/x/y`, SUB),
    ).toBeNull();
  });

  it("keys up to 300 characters directly, longer ones by SHA-256", () => {
    const base = `/subscriptions/${SUB}/providers/microsoft.advisor/recommendations/`;
    for (let total = 291; total <= 301; total++) {
      const id = base + "a".repeat(total - "advisor:".length - base.length);
      const key = advisorIdentityKey(id.toUpperCase());
      if (total <= 300) expect(key).toBe(`advisor:${id}`);
      else expect(key).toMatch(/^advisor:sha256:[0-9a-f]{64}$/);
      expect(advisorIdentityKey(id)).toBe(key);
    }
  });
});
