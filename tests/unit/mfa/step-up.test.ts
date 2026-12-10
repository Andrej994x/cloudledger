import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatSetupKey,
  isCompleteTotpCode,
  MFA_THROTTLED,
  mfaErrorMessage,
  normalizeTotpCode,
} from "@/features/mfa/mfa-messages";
import { activityLabel, describeUserAgent } from "@/features/mfa/security-labels";
import {
  hasRecentSecondFactor,
  isMfaRequired,
  isStepUpRequired,
  lastSecondFactorAt,
  mfaUrl,
  requestStepUp,
  settleStepUp,
  StepUpCancelledError,
  subscribeStepUp,
  withStepUp,
} from "@/lib/mfa/step-up";

/**
 * Step-up authentication and MFA display helpers. The database decides (pgTAP 023 and
 * tests/integration/mfa-enforcement.test.ts); these copies only choose what the app shows.
 */
const NOW = 1_800_000_000;

describe("recent second factor (client copy of private.mfa_recent)", () => {
  it("accepts an aal2 token with an authenticator code from the last 10 minutes", () => {
    expect(
      hasRecentSecondFactor({ aal: "aal2", amr: [{ method: "totp", timestamp: NOW - 599 }] }, NOW),
    ).toBe(true);
  });

  it("refuses old codes, aal1 tokens, password-only amr and future timestamps", () => {
    expect(
      hasRecentSecondFactor({ aal: "aal2", amr: [{ method: "totp", timestamp: NOW - 601 }] }, NOW),
    ).toBe(false);
    expect(
      hasRecentSecondFactor({ aal: "aal1", amr: [{ method: "totp", timestamp: NOW }] }, NOW),
    ).toBe(false);
    expect(
      hasRecentSecondFactor({ aal: "aal2", amr: [{ method: "password", timestamp: NOW }] }, NOW),
    ).toBe(false);
    expect(
      hasRecentSecondFactor({ aal: "aal2", amr: [{ method: "totp", timestamp: NOW + 3600 }] }, NOW),
    ).toBe(false);
    expect(hasRecentSecondFactor(null, NOW)).toBe(false);
  });

  it("uses the newest second-factor entry and ignores malformed ones", () => {
    expect(
      lastSecondFactorAt([
        { method: "totp", timestamp: NOW - 900 },
        { method: "password", timestamp: NOW },
        { method: "totp", timestamp: NOW - 60 },
        { method: "totp", timestamp: "soon" },
        null,
      ]),
    ).toBe(NOW - 60);
    expect(lastSecondFactorAt("not an array")).toBeNull();
  });
});

describe("error detection", () => {
  it("recognizes step-up refusals from the database, repositories and server actions", () => {
    expect(isStepUpRequired({ code: "42501", message: "mfa_step_up_required" })).toBe(true);
    expect(isStepUpRequired({ code: "mfa_step_up_required", message: "Confirm…" })).toBe(true);
    expect(isStepUpRequired({ ok: false, stepUp: true })).toBe(true);
    expect(isStepUpRequired({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isStepUpRequired(null)).toBe(false);
  });

  it("recognizes a missing second factor without matching step-up", () => {
    expect(isMfaRequired({ code: "42501", message: "mfa_required" })).toBe(true);
    expect(isMfaRequired({ code: "mfa_required" })).toBe(true);
    expect(isMfaRequired({ message: "mfa_step_up_required" })).toBe(false);
  });

  it("builds the second-step URL with an encoded return path", () => {
    expect(mfaUrl("/app/costs?range=30d")).toBe("/mfa?next=%2Fapp%2Fcosts%3Frange%3D30d");
  });
});

describe("withStepUp", () => {
  afterEach(() => settleStepUp(false));

  it("returns at once when no code is needed", async () => {
    const op = vi.fn(async () => ({ ok: true }));
    await expect(withStepUp(op)).resolves.toEqual({ ok: true });
    expect(op).toHaveBeenCalledTimes(1);
  });

  it("asks once, then repeats the operation after a verified code", async () => {
    const unsubscribe = subscribeStepUp((request) => {
      if (request) queueMicrotask(() => settleStepUp(true));
    });
    const op = vi
      .fn<() => Promise<{ ok: boolean; stepUp?: true }>>()
      .mockResolvedValueOnce({ ok: false, stepUp: true })
      .mockResolvedValueOnce({ ok: true });
    await expect(withStepUp(op)).resolves.toEqual({ ok: true });
    expect(op).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("does not repeat a thrown refusal when the user dismisses the prompt", async () => {
    const unsubscribe = subscribeStepUp((request) => {
      if (request) queueMicrotask(() => settleStepUp(false));
    });
    const op = vi.fn(async () => {
      throw Object.assign(new Error("Confirm"), { code: "mfa_step_up_required" });
    });
    await expect(withStepUp(op)).rejects.toBeInstanceOf(StepUpCancelledError);
    expect(op).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("shares one prompt between concurrent requests", async () => {
    let prompts = 0;
    const unsubscribe = subscribeStepUp((request) => {
      if (request) prompts++;
    });
    const a = requestStepUp();
    const b = requestStepUp();
    settleStepUp(true);
    await expect(Promise.all([a, b])).resolves.toEqual([true, true]);
    expect(prompts).toBe(1);
    unsubscribe();
  });

  it("answers false when no prompt is mounted (server rendering, tests)", async () => {
    await expect(requestStepUp()).resolves.toBe(false);
  });
});

describe("MFA display helpers", () => {
  it("normalizes typed codes", () => {
    expect(normalizeTotpCode("123 456")).toBe("123456");
    expect(normalizeTotpCode("12a3456789")).toBe("123456");
    expect(isCompleteTotpCode("123456")).toBe(true);
    expect(isCompleteTotpCode("12345")).toBe(false);
  });

  it("groups the setup key for manual entry", () => {
    expect(formatSetupKey("jbswy3dpehpk3pxpjbswy3dp")).toBe("JBSW Y3DP EHPK 3PXP JBSW Y3DP");
  });

  it("maps Supabase Auth errors to fixed messages", () => {
    expect(mfaErrorMessage({ code: "mfa_verification_failed" })).toMatch(/did not work/);
    expect(mfaErrorMessage({ code: "mfa_challenge_expired" })).toMatch(/expired/);
    expect(mfaErrorMessage({ status: 429 })).toMatch(/Too many/);
    // Phase 6: a 429 from the MFA Verification Attempt hook (no Supabase rate-limit code) is the
    // per-account pause; Supabase Auth's own request limit keeps its message.
    expect(mfaErrorMessage({ status: 429 })).toBe(MFA_THROTTLED);
    expect(mfaErrorMessage({ code: "over_request_rate_limit", status: 429 })).not.toBe(
      MFA_THROTTLED,
    );
    expect(mfaErrorMessage({ code: "something_new", status: 400 })).toBe(
      "The authenticator could not be verified. Try again.",
    );
  });

  it("describes sessions and activity without exposing raw values", () => {
    expect(
      describeUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      ),
    ).toBe("Chrome on Windows");
    expect(
      describeUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari on iOS");
    expect(describeUserAgent("node")).toBe("API client");
    expect(describeUserAgent(null)).toBe("Unknown device");
    expect(activityLabel("factor_unenrolled")).toBe("Authenticator removed");
    expect(activityLabel("unknown_action")).toBe("Account activity");
    // A07-002: rate-limit events have their own label.
    expect(activityLabel("rate_limited")).toMatch(/repeated too often/);
    // R6-001: automatic identity linking is shown (Supabase Auth sends no email for it).
    expect(activityLabel("identity_linked")).toBe("Sign-in method added");
  });
});
