"use client";

import { Loader2, MailCheck, RotateCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CAPTCHA_FAILED, useCaptcha } from "@/features/auth/captcha";
import { callbackUrl, RESEND_COOLDOWN_SECONDS, retryAfterSeconds } from "@/features/auth/oauth";
import { createClient } from "@/lib/supabase/client";

export type EmailKind = "signup" | "recovery";

/**
 * Sends (again) a verification or password-reset email. Supabase Auth answers the same way
 * whether or not the address has an account, and enforces the per-address interval itself
 * (429 with the remaining seconds), so the countdown follows the server.
 */
export async function sendAuthEmail(
  kind: EmailKind,
  email: string,
  next: string,
  captcha: { captchaToken?: string } = {},
): Promise<{ ok: true } | { ok: false; retryAfter?: number; message: string }> {
  try {
    const auth = createClient().auth;
    const { error } =
      kind === "signup"
        ? await auth.resend({
            type: "signup",
            email,
            options: { emailRedirectTo: callbackUrl(next, "signup"), ...captcha },
          })
        : await auth.resetPasswordForEmail(email, {
            redirectTo: callbackUrl("/reset-password", "recovery"),
            ...captcha,
          });
    if (!error) return { ok: true };
    if (error.code === "captcha_failed") return { ok: false, message: CAPTCHA_FAILED };
    if (error.status === 429) {
      const retryAfter = retryAfterSeconds(error.message);
      return {
        ok: false,
        retryAfter,
        message: `Please wait ${retryAfter} seconds before requesting another email.`,
      };
    }
    return { ok: false, message: "The email could not be sent right now. Try again shortly." };
  } catch {
    return {
      ok: false,
      message: "CloudLedger could not be reached. Check your connection and try again.",
    };
  }
}

/** A "Resend" button with a visible countdown that prevents rapid repeats. */
export function ResendButton({
  kind,
  email,
  next,
  initialCooldown = RESEND_COOLDOWN_SECONDS,
  label = "Resend email",
}: {
  kind: EmailKind;
  email: string;
  next: string;
  initialCooldown?: number;
  label?: string;
}) {
  const [remaining, setRemaining] = useState(initialCooldown);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const busy = useRef(false);
  const captcha = useCaptcha("resend");

  useEffect(() => {
    if (remaining <= 0) return;
    const t = window.setTimeout(() => setRemaining((r) => r - 1), 1000);
    return () => window.clearTimeout(t);
  }, [remaining]);

  const resend = async () => {
    if (busy.current || remaining > 0 || !captcha.ready) return;
    busy.current = true;
    setPending(true);
    setStatus(null);
    const res = await sendAuthEmail(kind, email, next, captcha.options);
    captcha.reset();
    busy.current = false;
    setPending(false);
    if (res.ok) {
      setStatus({ tone: "ok", text: "A new email is on its way." });
      setRemaining(RESEND_COOLDOWN_SECONDS);
    } else {
      setStatus({ tone: "error", text: res.message });
      if (res.retryAfter) setRemaining(res.retryAfter);
    }
  };

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-11 w-full"
        onClick={resend}
        disabled={pending || remaining > 0 || !captcha.ready}
        aria-describedby={status ? "resend-status" : undefined}
      >
        {pending ? (
          <Loader2 aria-hidden className="animate-spin" />
        ) : (
          <RotateCw aria-hidden className="size-4" />
        )}
        {pending ? "Sending…" : remaining > 0 ? `${label} in ${remaining}s` : label}
      </Button>
      {captcha.element}
      {status && (
        <p
          id="resend-status"
          role={status.tone === "error" ? "alert" : "status"}
          className={
            status.tone === "error"
              ? "rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"
              : "text-center text-sm text-success"
          }
        >
          {status.text}
        </p>
      )}
    </div>
  );
}

/**
 * "Check your email" after sign-up, a verification resend or a reset request. The wording
 * never confirms whether the address has an account (no enumeration).
 */
export function EmailSentPanel({
  kind,
  email,
  next = "/onboarding",
  onChangeEmail,
}: {
  kind: EmailKind;
  email: string;
  next?: string;
  onChangeEmail?: () => void;
}) {
  return (
    <div className="grid gap-6">
      <div role="status" className="grid justify-items-center gap-3 text-center">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <MailCheck aria-hidden className="size-7" />
        </span>
        <h2 className="text-lg font-semibold tracking-tight">Check your email</h2>
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          {kind === "signup" ? "We've sent a verification link to" : "If an account exists for"}{" "}
          <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere] text-foreground">
            {email}
          </span>
          {kind === "signup"
            ? ". Open it to activate your account."
            : ", we've sent it a link to reset the password."}
        </p>
      </div>
      <ul className="grid gap-1.5 rounded-xl border bg-surface/70 px-4 py-3 text-sm text-muted-foreground">
        <li>The link expires in 1 hour and works once.</li>
        <li>Open it in this browser to continue where you left off.</li>
        <li>Nothing arrived? Check your spam folder, then resend.</li>
        {kind === "signup" && (
          <li>
            Already have an account?{" "}
            <Link href="/login" className="text-primary underline underline-offset-2">
              Sign in
            </Link>{" "}
            or{" "}
            <Link href="/forgot-password" className="text-primary underline underline-offset-2">
              reset your password
            </Link>
            .
          </li>
        )}
      </ul>
      <div className="grid gap-3">
        <ResendButton kind={kind} email={email} next={next} />
        {onChangeEmail ? (
          <Button type="button" variant="ghost" className="w-full" onClick={onChangeEmail}>
            Use a different email address
          </Button>
        ) : null}
        <p className="text-center text-sm">
          <Link
            href="/login"
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
