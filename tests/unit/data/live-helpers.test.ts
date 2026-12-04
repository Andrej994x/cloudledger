import { describe, expect, it } from "vitest";
import { sanitizeSearch } from "@/lib/data/live-repository";

describe("sanitizeSearch", () => {
  it("keeps ordinary resource-name characters", () => {
    expect(sanitizeSearch("vm-web-01")).toBe("vm-web-01");
    expect(sanitizeSearch("rg_prod/app.service:1@x")).toBe("rg_prod/app.service:1@x");
    expect(sanitizeSearch("Müller Café")).toBe("Müller Café");
  });

  it("strips PostgREST filter syntax and wildcards", () => {
    // , ( ) * % " are significant in PostgREST `or=` filters / LIKE patterns.
    expect(sanitizeSearch("a,b(c)*d%e\"f'g")).toBe("a b c d e f g");
    expect(sanitizeSearch("name.eq.x),id.neq.(")).toBe("name.eq.x id.neq.");
  });

  it("collapses whitespace, trims and bounds length", () => {
    expect(sanitizeSearch("  a   b  ")).toBe("a b");
    expect(sanitizeSearch(undefined)).toBe("");
    expect(sanitizeSearch("x".repeat(500))).toHaveLength(100);
  });
});
