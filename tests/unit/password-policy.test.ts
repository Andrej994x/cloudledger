import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESEND_COOLDOWN_SECONDS, retryAfterSeconds } from "@/features/auth/oauth";
import {
  emailOnlySchema,
  loginSchema,
  passwordSchema,
  resetPasswordSchema,
  signupSchema,
} from "@/lib/validation/auth";
import {
  meetsPasswordPolicy,
  PASSWORD_MIN_LENGTH,
  PASSWORD_RULES,
  passwordStrength,
} from "@/lib/validation/password";

/**
 * Registration and password UX: the browser policy matches what Supabase Auth enforces, the
 * strength meter guides without being the gate, the form schemas give actionable messages,
 * and the resend countdown follows the server's interval.
 */
const config = readFileSync("supabase/config.toml", "utf8");
const section = (name: string) => {
  const start = config.indexOf(`[${name}]`);
  expect(start, `[${name}] exists`).toBeGreaterThanOrEqual(0);
  const rest = config.slice(start + name.length + 2);
  return rest.slice(0, rest.search(/^\[/m));
};

describe("password policy matches Supabase Auth", () => {
  it("uses the same minimum length and character requirements", () => {
    const auth = section("auth");
    expect(auth).toMatch(new RegExp(`^minimum_password_length = ${PASSWORD_MIN_LENGTH}$`, "m"));
    expect(auth).toMatch(/^password_requirements = "lower_upper_letters_digits"$/m);
    expect(PASSWORD_RULES.map((r) => r.id)).toEqual(["length", "lower", "upper", "digit"]);
  });

  it("limits resend and reset emails per address to the countdown shown in the UI", () => {
    expect(section("auth.email")).toMatch(
      new RegExp(`^max_frequency = "${RESEND_COOLDOWN_SECONDS}s"$`, "m"),
    );
    expect(section("auth.email")).toMatch(/^enable_confirmations = true$/m);
  });

  it("agrees between the live checklist, the schema and the policy check", () => {
    const samples = [
      "",
      "short1A",
      "alllowercase1",
      "ALLUPPERCASE1",
      "NoDigitsHere",
      "Valid-Passw0rd",
      "Correct horse 7 Battery",
      `A1${"a".repeat(71)}`, // 73 bytes: over bcrypt's limit
      "Ünïcødé-Pässwörd-1",
    ];
    for (const p of samples) {
      const checklist =
        PASSWORD_RULES.every((r) => r.test(p)) && new TextEncoder().encode(p).length <= 72;
      expect(meetsPasswordPolicy(p), p).toBe(checklist);
      expect(passwordSchema.safeParse(p).success, p).toBe(checklist);
    }
  });

  it("reports each unmet requirement with an actionable message", () => {
    const r = passwordSchema.safeParse("abc");
    expect(r.success).toBe(false);
    const messages = r.error!.issues.map((i) => i.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        "Use at least 10 characters",
        "Include an uppercase letter",
        "Include a number",
      ]),
    );
  });
});

describe("password strength", () => {
  it("is empty for no input and capped while the policy is unmet", () => {
    expect(passwordStrength("")).toEqual({ score: 0, label: "Too weak", hint: null });
    expect(passwordStrength("zq;vbx!kwpemr#tj").score).toBeLessThanOrEqual(1); // no upper/digit
  });

  it("rates long, varied passwords higher than short ones", () => {
    const fair = passwordStrength("Tulip7vase");
    const strong = passwordStrength("Tulip7vase-Orbit!Quarry");
    expect(strong.score).toBe(4);
    expect(strong.label).toBe("Strong");
    expect(strong.hint).toBeNull();
    expect(strong.score).toBeGreaterThan(fair.score);
  });

  it("penalises common passwords, personal details and sequences with a hint", () => {
    expect(passwordStrength("Password12345").hint).toBe("Avoid common words and passwords.");
    expect(passwordStrength("Password12345").score).toBeLessThanOrEqual(1);
    const personal = passwordStrength("Jovanovic2026X", ["Ana Jovanovic", "ana@example.com"]);
    expect(personal.hint).toBe("Avoid your name or email address.");
    expect(personal.score).toBeLessThanOrEqual(1);
    expect(passwordStrength("Abcdefgh1234").hint).toMatch(/sequences/);
  });
});

describe("auth form schemas", () => {
  const valid = {
    fullName: "Ana",
    email: "ana@example.com",
    password: "Valid-Passw0rd",
    confirm: "Valid-Passw0rd",
    acceptTerms: true,
  };

  it("requires accepting the Terms of Service and Privacy Policy", () => {
    const r = signupSchema.safeParse({ ...valid, acceptTerms: false });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]).toMatchObject({
      path: ["acceptTerms"],
      message: "Accept the Terms of Service and Privacy Policy to continue",
    });
  });

  it("requires a matching confirmation on sign-up and reset", () => {
    for (const schema of [signupSchema, resetPasswordSchema]) {
      const missing = schema.safeParse({ ...valid, confirm: "" });
      expect(missing.error!.issues.map((i) => i.message)).toContain("Confirm your password");
      const mismatch = schema.safeParse({ ...valid, confirm: "Valid-Passw0rd!" });
      expect(mismatch.error!.issues).toEqual([
        expect.objectContaining({ path: ["confirm"], message: "Passwords do not match" }),
      ]);
    }
  });

  it("normalizes emails and explains invalid ones", () => {
    expect(emailOnlySchema.parse({ email: "  Ana@Example.COM " }).email).toBe("ana@example.com");
    expect(emailOnlySchema.safeParse({ email: "" }).error!.issues[0]!.message).toBe(
      "Enter your email address",
    );
    expect(emailOnlySchema.safeParse({ email: "ana@" }).error!.issues[0]!.message).toBe(
      "Enter a valid email address, like name@example.com",
    );
  });

  it("does not apply the new-password policy at sign-in (existing passwords keep working)", () => {
    expect(loginSchema.safeParse({ email: "a@b.co", password: "old" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
  });
});

describe("rate-limit responses", () => {
  it("reads the remaining seconds from Supabase Auth's message", () => {
    expect(
      retryAfterSeconds("For security purposes, you can only request this after 42 seconds."),
    ).toBe(42);
    expect(
      retryAfterSeconds("For security purposes, you can only request this after 1 second."),
    ).toBe(1);
    expect(retryAfterSeconds("Email rate limit exceeded")).toBe(60);
  });
});
