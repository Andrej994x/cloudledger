import { describe, expect, it } from "vitest";
import { sanitizeSearch } from "@/lib/data/live-repository";
import { directorySearchText } from "@/lib/data/repository";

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

/** C-01: the database compares the text as it is, so nothing of a name may be taken out of it. */
describe("directorySearchText", () => {
  it.each([
    "ana.petrova_example.com#EXT#@contoso.onmicrosoft.com",
    "o'brien+test@contoso.example",
    'Finance (EU), 100% & R&D * _test_ "quoted" \\ back',
    "Ангела Müller 山田 🙂",
  ])("keeps every sign of %s", (text) => {
    expect(directorySearchText(text)).toBe(text);
  });

  it("leaves out control characters only, which no stored text can contain", () => {
    expect(directorySearchText("  a\u0000b\tc\n")).toBe("a b c");
    expect(directorySearchText(undefined)).toBe("");
  });

  it("is never longer than the database accepts, and never cuts a character in half", () => {
    expect([...directorySearchText("x".repeat(500))]).toHaveLength(200);
    const cut = directorySearchText("🙂".repeat(300));
    expect([...cut]).toHaveLength(200);
    expect(cut).toBe("🙂".repeat(200));
    expect(directorySearchText(`${"x".repeat(199)} y`)).toBe("x".repeat(199));
  });
});
