import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * PL-01: the C2–C6 migration is frozen before it is applied to any persistent database
 * (docs/progress/C2_C6_REAL_AZURE_PLAN.md, P5). Supabase records only the version, so an
 * in-place edit after application would leave that database silently different. Any later
 * schema change is a new migration; this hash changes only with an owner-approved re-freeze.
 * Hashed with LF line endings, so the result does not depend on the checkout's line endings.
 */
const FROZEN = {
  file: "supabase/migrations/20261224000100_c2_c6_azure_expansion.sql",
  sha256: "1490ad356553697bf4d279a8ee960cf3828474747d3f9a553e7da9b46f9b5810",
};

describe("frozen migrations", () => {
  it("the C2–C6 migration is unchanged since its freeze", () => {
    const text = readFileSync(FROZEN.file, "utf8").replace(/\r\n/g, "\n");
    expect(createHash("sha256").update(text, "utf8").digest("hex")).toBe(FROZEN.sha256);
  });
});
