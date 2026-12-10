import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * OD-07: the database's maximum session age (enforced on every plan, Free included) equals the
 * `[auth.sessions] timebox` that Team/Pro projects apply in Supabase Auth.
 */
describe("maximum session age", () => {
  it("matches the configured time-box", () => {
    const config = readFileSync(join(process.cwd(), "supabase", "config.toml"), "utf8");
    const timebox = /^\s*timebox\s*=\s*"(\d+)h"/m.exec(config)?.[1];
    const dir = join(process.cwd(), "supabase", "migrations");
    const re = /function private\.session_max_age\(\)[\s\S]*?select interval '(\d+) hours'/g;
    let latest: string | null = null;
    for (const file of readdirSync(dir).sort())
      for (const m of readFileSync(join(dir, file), "utf8").matchAll(re)) latest = m[1];
    expect(timebox).toBeDefined();
    expect(latest).toBe(timebox);
  });
});
