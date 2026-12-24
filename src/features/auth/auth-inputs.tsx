"use client";

import { Eye, EyeOff, Loader2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { callbackUrl } from "@/features/auth/oauth";
import { googleLoginEnabled } from "@/lib/env/public";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

/**
 * Password field with a show/hide toggle. Only the input's `type` changes; the value is
 * never copied anywhere else. The toggle is a separate button with its own label, so the
 * field keeps the accessible name of its `<label>`.
 */
export function PasswordInput({ className, id, ...props }: ComponentProps<"input">) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={visible ? "text" : "password"}
        className={cn("pr-11", className)}
        {...props}
      />
      <button
        type="button"
        aria-label={visible ? "Hide password" : "Show password"}
        aria-controls={id}
        aria-pressed={visible}
        onClick={() => setVisible((v) => !v)}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
      >
        {visible ? (
          <EyeOff aria-hidden className="size-4" />
        ) : (
          <Eye aria-hidden className="size-4" />
        )}
      </button>
    </div>
  );
}

/** Google's multicolour "G" mark, as published in Google's sign-in branding guidelines. */
export function GoogleIcon() {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className="size-[18px]">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

const PROVIDER_BUTTON =
  "relative h-11 w-full gap-2.5 compact:pointer-fine:h-10 text-[15px] font-medium transition-[background-color,border-color,box-shadow]";

/**
 * "Continue with Google" through Supabase Auth (PKCE: the browser client stores the code
 * verifier in a cookie and `/auth/callback` exchanges the code on the server).
 *
 * Inactive unless the deployment enables it (`NEXT_PUBLIC_GOOGLE_LOGIN_ENABLED`): then the
 * button is `aria-disabled`, does nothing and shows a "Soon" badge.
 */
export function GoogleButton({ next }: { next: string }) {
  const enabled = googleLoginEnabled();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Coming back with the browser's Back button restores this page from the back-forward
  // cache with the button still "redirecting"; reset it so the visitor can try again.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  if (!enabled) {
    return (
      <>
        <Button
          type="button"
          variant="outline"
          aria-disabled="true"
          aria-describedby="google-signin-status"
          onClick={(e) => e.preventDefault()}
          className={cn(PROVIDER_BUTTON, "cursor-not-allowed hover:bg-surface")}
        >
          <GoogleIcon />
          Continue with Google
          <span
            aria-hidden
            className="absolute right-3 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
          >
            Soon
          </span>
        </Button>
        <span id="google-signin-status" className="sr-only">
          Google sign-in is not available yet.
        </span>
      </>
    );
  }

  const start = async () => {
    if (pending) return;
    setError(null);
    setPending(true);
    const { error: e } = await createClient().auth.signInWithOAuth({
      provider: "google",
      options: {
        // Terms are accepted on /accept-terms after sign-in, never from this URL (OD-03).
        redirectTo: callbackUrl(next, "oauth"),
        // Let people with several Google accounts choose; no offline access is requested.
        queryParams: { prompt: "select_account" },
      },
    });
    // On success the browser is already navigating to Google.
    if (e) {
      setPending(false);
      setError("Google sign-in is unavailable right now. Try again or use your email.");
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={start}
        aria-busy={pending || undefined}
        disabled={pending}
        className={cn(PROVIDER_BUTTON, "hover:border-foreground/20 hover:shadow-sm")}
      >
        {pending ? <Loader2 aria-hidden className="size-[18px] animate-spin" /> : <GoogleIcon />}
        {pending ? "Redirecting to Google…" : "Continue with Google"}
      </Button>
      {error && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      <p className="text-center text-xs leading-relaxed text-muted-foreground">
        New to CloudLedger? You will be asked to accept the{" "}
        <LegalLink href={TERMS_PATH}>Terms of Service</LegalLink> and{" "}
        <LegalLink href={PRIVACY_PATH}>Privacy Policy</LegalLink> before you continue.
      </p>
    </>
  );
}

/** Legal links open in a new tab so a half-filled form is not lost. */
export function LegalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener"
      className="text-foreground underline underline-offset-2 hover:decoration-2"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </Link>
  );
}

export function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-xs tracking-wide text-muted-foreground uppercase">
      <Separator className="flex-1" />
      or
      <Separator className="flex-1" />
    </div>
  );
}
