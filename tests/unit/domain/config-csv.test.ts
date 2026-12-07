import { describe, expect, it } from "vitest";
import {
  compareSnapshots,
  configHash,
  diffConfig,
  isSecretKey,
  sanitizeConfig,
  stableStringify,
} from "@/lib/domain/config-diff";
import { csvFilename, sanitizeCsvCell, toCsv } from "@/lib/domain/csv";

describe("configuration snapshots", () => {
  it("removes secrets and volatile metadata recursively", () => {
    const clean = sanitizeConfig({
      etag: "W/1",
      provisioningState: "Succeeded",
      siteConfig: { connectionStrings: [{ value: "Server=x;Password=y" }], minTlsVersion: "1.2" },
      accessKeys: ["k"],
      adminPassword: "x",
      nested: { clientSecret: "s", sasToken: "t", ok: 1 },
    });
    expect(clean).toEqual({ nested: { ok: 1 }, siteConfig: { minTlsVersion: "1.2" } });
    expect(isSecretKey("primaryKey")).toBe(true);
    expect(isSecretKey("location")).toBe(false);
  });

  it("is insensitive to key order", () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(
      stableStringify({ a: { c: 3, d: 2 }, b: 1 }),
    );
    expect(configHash({ b: 1, a: 2 })).toBe(configHash({ a: 2, b: 1 }));
    expect(configHash({ a: 1 })).not.toBe(configHash({ a: 2 }));
    expect(configHash({ a: 1 })).toMatch(/^[0-9a-f]{16}$/);
  });

  it("reports precise property paths", () => {
    expect(diffConfig({ a: { b: 1, c: [1] } }, { a: { b: 2, c: [1], d: true } })).toEqual([
      { path: "a.b", before: 1, after: 2 },
      { path: "a.d", before: null, after: true },
    ]);
  });

  it("separates tag, configuration and status changes and ignores volatile noise", () => {
    const before = {
      tags: { env: "dev" },
      properties: { etag: "1", httpsOnly: false },
      status: "Running",
    };
    const same = compareSnapshots(before, {
      ...before,
      properties: { etag: "2", httpsOnly: false },
    });
    expect(same.changed).toBe(false);
    const changed = compareSnapshots(before, {
      tags: { env: "prod" },
      properties: { httpsOnly: true },
      status: "Stopped",
    });
    expect(changed.tagChanges).toEqual([{ path: "tags.env", before: "dev", after: "prod" }]);
    expect(changed.configChanges).toEqual([
      { path: "properties.httpsOnly", before: false, after: true },
    ]);
    expect(changed.statusChange).toEqual({ path: "status", before: "Running", after: "Stopped" });
  });
});

describe("CSV export", () => {
  it.each(["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\tx", "\rx"])(
    "neutralizes formula prefix %j",
    (v) => {
      expect(sanitizeCsvCell(v).replace(/^"/, "")).toMatch(/^'/);
    },
  );

  // F-241: line feed, full-width / small-form variants and whitespace-led triggers.
  it.each([
    "\nx",
    "\n=1+1",
    "\uFF1D1+1",
    "\uFF0Bcmd",
    "\uFF0D2+3",
    "\uFF20SUM(A1)",
    "\uFE661+1",
    "\uFE62cmd",
    "\uFE632",
    "\uFE6BSUM(A1)",
    " =1+1",
    "\u00A0=1+1",
    "\u3000\uFF1D1+1",
    "  @SUM(A1)",
  ])("neutralizes formula prefix %j (F-241)", (v) => {
    const out = sanitizeCsvCell(v);
    expect(out.replace(/^"/, "")).toMatch(/^'/);
    // The original text is preserved after the guard.
    expect(out.replace(/^"'?|"$/g, "").replace(/^'/, "")).toBe(v);
  });

  it("leaves ordinary text, including text with inner symbols, unchanged", () => {
    for (const v of ["web-01", "a=b", "rg-prod", "user@example.com", "Cost (EUR)", "x - y"])
      expect(sanitizeCsvCell(v)).toBe(v.includes(",") ? `"${v}"` : v);
  });

  it("keeps numbers, including negatives, numeric", () => {
    expect(sanitizeCsvCell(-12.5)).toBe("-12.5");
    expect(sanitizeCsvCell(Number.NaN)).toBe("");
    expect(sanitizeCsvCell(null)).toBe("");
  });

  it("quotes separators and escapes quotes", () => {
    expect(sanitizeCsvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
  });

  it("produces a BOM-prefixed CRLF document and safe filenames", () => {
    const csv = toCsv(
      [{ n: "=x", v: 1 }],
      [
        { header: "Name", value: (r) => r.n },
        { header: "Value", value: (r) => r.v },
      ],
    );
    expect(csv).toBe("﻿Name,Value\r\n'=x,1\r\n");
    expect(csvFilename("Cost / Report!", "2026-12-04")).toBe(
      "cloudledger-cost-report-2026-12-04.csv",
    );
    expect(csvFilename("../../", "2026-12-04")).toBe("cloudledger-export-2026-12-04.csv");
  });
});
