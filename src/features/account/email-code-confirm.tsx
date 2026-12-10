"use client";

import { useState } from "react";
import { describedBy, FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CAPTCHA_FAILED, useCaptcha } from "@/features/auth/captcha";
import { FormError, OFFLINE } from "@/features/auth/form-kit";
import { retryAfterSeconds } from "@/features/auth/oauth";
import { createClient } from "@/lib/supabase/client";
import { verificationCodeSchema } from "@/lib/validation/account";

/**
 * Confirms the user by signing in again with a code emailed to the account address (OD-09).
 * Supabase Auth sends the code (`signInWithOtp`, existing accounts only, CAPTCHA-protected) and
 * verifies it (`verifyOtp`), starting a new session whose token records an `otp` sign-in. The
 * database accepts that sign-in for 10 minutes as confirmation (`private.recent_sign_in`).
 * Used by accounts without a password, which cannot confirm by re-entering one.
 */
export function EmailCodeConfirm({
  email,
  intro,
  onConfirmed,
}: {
  email: string;
  intro: string;
  onConfirmed: () => void | Promise<void>;
}) {
  const captcha = useCaptcha("reauthenticate");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const { error: e } = await createClient().auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, ...captcha.options },
      });
      captcha.reset();
      if (!e) setSent(true);
      else if (e.code === "captcha_failed") setError(CAPTCHA_FAILED);
      else if (e.status === 429 || e.code === "over_email_send_rate_limit")
        setError(`Wait ${retryAfterSeconds(e.message)} seconds before requesting another code.`);
      else setError("The code could not be sent. Try again.");
    } catch {
      setError(OFFLINE);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (busy) return;
    setCodeError(null);
    setError(null);
    const parsed = verificationCodeSchema.safeParse(code);
    if (!parsed.success) {
      setCodeError(parsed.error.issues[0]?.message ?? "Enter the code");
      return;
    }
    setBusy(true);
    try {
      const { error: e } = await createClient().auth.verifyOtp({
        email,
        token: parsed.data,
        type: "email",
      });
      if (e) {
        if (e.status === 429) setError("Too many attempts. Wait a minute, then try again.");
        else setCodeError("That code is invalid or has expired. Request a new one.");
        return;
      }
      setCode("");
      await onConfirmed();
    } catch {
      setError(OFFLINE);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-3">
      <FormError message={error} />
      <p className="text-sm text-muted-foreground">{intro}</p>
      {!sent ? (
        <div className="grid gap-2">
          {captcha.element}
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void send()}
              disabled={busy || !captcha.ready}
              aria-busy={busy || undefined}
            >
              {busy ? "Sending…" : "Email me a code"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          <FormField
            label="Sign-in code"
            htmlFor="email-confirm-code"
            error={codeError ?? undefined}
            hint={`Enter the 6-digit code we emailed to ${email}.`}
          >
            <Input
              id="email-confirm-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="[0-9]*"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              onKeyDown={(e) => {
                // The field can sit inside another form: Enter confirms the code only.
                if (e.key === "Enter") {
                  e.preventDefault();
                  void verify();
                }
              }}
              className="w-36 font-mono tracking-[0.3em]"
              {...describedBy(
                "email-confirm-code",
                codeError ?? undefined,
                !codeError && "email-confirm-code-hint",
              )}
            />
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void verify()}
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? "Checking…" : "Confirm"}
            </Button>
            <Button
              type="button"
              variant="link"
              size="sm"
              disabled={busy}
              onClick={() => {
                setSent(false);
                setCode("");
              }}
            >
              Send a new code
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
