import { describe, expect, it } from "vitest";
import {
  AVATAR_PATH_RE,
  avatarFileProblem,
  isAvatarType,
  isOwnAvatarPath,
  newAvatarPath,
  sniffImageType,
} from "@/lib/account/avatar";
import { isRecentlyAuthenticated, lastAuthenticatedAt } from "@/lib/account/reauth";
import {
  changeEmailSchema,
  changePasswordSchema,
  deleteAccountSchema,
  setPasswordSchema,
  verificationCodeSchema,
} from "@/lib/validation/account";

const USER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const bytes = (...b: number[]) => Uint8Array.from([...b, ...Array<number>(16).fill(0)]);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0);
const WEBP = bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">');
const TEST_ONLY_PASSWORD = "TEST_ONLY_Maple7leaf";
const TEST_ONLY_NEW_PASSWORD = "TEST_ONLY_Cedar8bark";

describe("profile picture files", () => {
  it("recognizes PNG, JPEG and WebP by content", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(WEBP)).toBe("image/webp");
  });

  it("rejects other content whatever the file is called", () => {
    expect(sniffImageType(SVG)).toBeNull();
    expect(sniffImageType(bytes(0x47, 0x49, 0x46, 0x38))).toBeNull(); // GIF
    expect(sniffImageType(bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49))).toBeNull();
    expect(avatarFileProblem({ size: 100 }, SVG)).toMatch(/PNG, JPEG or WebP/);
  });

  it("enforces the size limits", () => {
    expect(avatarFileProblem({ size: 0 }, PNG)).toMatch(/empty/);
    expect(avatarFileProblem({ size: 5 * 1024 * 1024 + 1 }, PNG)).toMatch(/5 MB/);
    expect(avatarFileProblem({ size: 5 * 1024 * 1024 }, PNG)).toBeNull();
  });

  it("accepts only the bucket's MIME types", () => {
    expect(isAvatarType("image/webp")).toBe(true);
    expect(isAvatarType("image/svg+xml")).toBe(false);
    expect(isAvatarType("constructor")).toBe(false);
  });

  it("creates unguessable paths in the user's own folder that the database accepts", () => {
    const a = newAvatarPath(USER, "image/webp");
    const b = newAvatarPath(USER, "image/webp");
    expect(a).not.toBe(b);
    expect(a).toMatch(AVATAR_PATH_RE);
    expect(a.startsWith(`${USER}/avatar-`)).toBe(true);
    expect(newAvatarPath(USER, "image/jpeg").endsWith(".jpeg")).toBe(true);
    expect(isOwnAvatarPath(USER, a)).toBe(true);
    expect(isOwnAvatarPath(OTHER, a)).toBe(false);
    expect(isOwnAvatarPath(USER, `${USER}/../${OTHER}/avatar-abcdefgh.png`)).toBe(false);
    expect(isOwnAvatarPath(USER, `${USER}/avatar-abcdefgh.svg`)).toBe(false);
  });
});

describe("recent authentication", () => {
  const now = 1_800_000_000;
  it("uses the newest password or emailed-code sign-in, not a Google sign-in (OD-09)", () => {
    expect(
      lastAuthenticatedAt([
        { method: "password", timestamp: now - 9000 },
        { method: "oauth", timestamp: now - 60 },
      ]),
    ).toBe(now - 9000);
    expect(
      lastAuthenticatedAt([
        { method: "password", timestamp: now - 9000 },
        { method: "otp", timestamp: now - 120 },
        { method: "totp", timestamp: now - 30 },
      ]),
    ).toBe(now - 120);
    expect(lastAuthenticatedAt([{ method: "oauth", timestamp: now - 60 }])).toBeNull();
    expect(lastAuthenticatedAt(undefined)).toBeNull();
    expect(lastAuthenticatedAt([{ method: "password", timestamp: "soon" }])).toBeNull();
  });

  it("accepts sign-ins within 10 minutes only", () => {
    const at = (method: string, timestamp: number) => [{ method, timestamp }];
    expect(isRecentlyAuthenticated(at("password", now - 599), now)).toBe(true);
    expect(isRecentlyAuthenticated(at("otp", now - 599), now)).toBe(true);
    expect(isRecentlyAuthenticated(at("password", now - 601), now)).toBe(false);
    expect(isRecentlyAuthenticated(at("oauth", now - 5), now)).toBe(false);
    expect(isRecentlyAuthenticated([{ timestamp: now - 5 }], now)).toBe(false);
    expect(isRecentlyAuthenticated([], now)).toBe(false);
    expect(isRecentlyAuthenticated(at("password", now + 3600), now)).toBe(false);
  });
});

describe("account forms", () => {
  it("normalizes a new email and refuses the current one", () => {
    const schema = changeEmailSchema("Me@Example.com");
    expect(schema.parse({ email: "  New@Example.com " })).toEqual({ email: "new@example.com" });
    expect(schema.safeParse({ email: "me@example.COM" }).error?.issues[0]?.message).toBe(
      "That is already your email address",
    );
    expect(schema.safeParse({ email: "not-an-email" }).success).toBe(false);
  });

  it("checks a password change", () => {
    const base = {
      currentPassword: TEST_ONLY_PASSWORD,
      password: TEST_ONLY_NEW_PASSWORD,
      confirm: TEST_ONLY_NEW_PASSWORD,
    };
    expect(changePasswordSchema.safeParse(base).success).toBe(true);
    const issues = (v: object) =>
      changePasswordSchema.safeParse({ ...base, ...v }).error?.issues.map((i) => i.message);
    expect(issues({ currentPassword: "" })).toContain("Enter your current password");
    expect(issues({ confirm: "TEST_ONLY_Other9pass" })).toContain("Passwords do not match");
    expect(issues({ password: TEST_ONLY_PASSWORD, confirm: TEST_ONLY_PASSWORD })).toContain(
      "Choose a password different from your current one",
    );
    expect(issues({ password: "short", confirm: "short" })).toContain(
      "Use at least 16 bytes (accented letters and other scripts count as 2–4)",
    );
  });

  it("checks a first password and the emailed code", () => {
    expect(
      setPasswordSchema.safeParse({
        password: TEST_ONLY_NEW_PASSWORD,
        confirm: TEST_ONLY_NEW_PASSWORD,
      }).success,
    ).toBe(true);
    expect(verificationCodeSchema.safeParse(" 123456 ").data).toBe("123456");
    expect(verificationCodeSchema.safeParse("12345").success).toBe(false);
    expect(verificationCodeSchema.safeParse("12a456").success).toBe(false);
  });

  it("requires the exact account email to delete", () => {
    const schema = deleteAccountSchema("me@example.com");
    expect(schema.safeParse({ confirmEmail: " ME@example.com ", password: "" }).success).toBe(true);
    expect(schema.safeParse({ confirmEmail: "me@example.co", password: "" }).success).toBe(false);
    expect(schema.safeParse({ confirmEmail: "", password: "" }).success).toBe(false);
  });
});
