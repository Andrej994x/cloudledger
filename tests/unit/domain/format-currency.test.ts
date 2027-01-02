import { describe, expect, it } from "vitest";
import { formatCurrency } from "@/lib/domain/format";

/** C71-B7: a small cost must never read as zero, whatever was formatted before it. */
describe("formatCurrency", () => {
  it("does not depend on the amount formatted first", () => {
    expect(formatCurrency(12_345, "EUR")).toBe("€12,345");
    expect(formatCurrency(0.42, "EUR")).toBe("€0.42");
    expect(formatCurrency(12_345, "EUR", { compact: true })).toBe("€12.3K");
    expect(formatCurrency(0.42, "EUR", { compact: true })).toBe("€0.42");
    expect(formatCurrency(999.99, "EUR")).toBe("€999.99");
  });

  it("shows an amount below half a cent as small, and only zero as zero", () => {
    expect(formatCurrency(0.0004, "EUR")).toBe("<€0.01");
    expect(formatCurrency(-0.0004, "EUR")).toBe(">-€0.01");
    expect(formatCurrency(0, "EUR")).toBe("€0.00");
    expect(formatCurrency(0.005, "EUR")).toBe("€0.01");
  });
});
