import { afterEach, describe, expect, it, vi } from "vitest";
import { admin, rawDb } from "../integration/helpers";
import { createConfirmedUser } from "../e2e/support/users";

/**
 * R45: tests create users and organizations, so the helpers that do it refuse any Supabase
 * other than the local stack before a request is made.
 */
describe("test tooling refuses a hosted Supabase project (R45)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("integration helpers refuse a hosted API and database", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abcdefgh.supabase.co");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_not_a_real_key");
    expect(() => admin()).toThrow(/non-local Supabase \(abcdefgh\.supabase\.co\)/);
    vi.stubEnv("SUPABASE_DB_URL", "postgresql://postgres:x@db.abcdefgh.supabase.co:5432/postgres");
    expect(() => rawDb()).toThrow(/non-local database/);
  });

  it("the E2E user helper refuses a hosted API", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abcdefgh.supabase.co");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_not_a_real_key");
    await expect(createConfirmedUser("guard")).rejects.toThrow(/non-local Supabase/);
  });

  it("accepts the local stack", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_not_a_real_key");
    expect(() => admin()).not.toThrow();
  });
});
