import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TERMS_VERSION } from "@/lib/legal";

/** The app's TERMS_VERSION mirrors the database's current version (latest definition wins). */
describe("Terms version", () => {
  it("matches the latest private.current_terms_version() migration", () => {
    const dir = join(process.cwd(), "supabase", "migrations");
    const re =
      /function private\.current_terms_version\(\)[\s\S]*?select '(\d{4}-\d{2}-\d{2})'::text/g;
    let latest: string | null = null;
    for (const file of readdirSync(dir).sort()) {
      for (const m of readFileSync(join(dir, file), "utf8").matchAll(re)) latest = m[1];
    }
    expect(latest).toBe(TERMS_VERSION);
  });
});
