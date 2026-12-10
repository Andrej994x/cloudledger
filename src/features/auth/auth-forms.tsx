"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { CredentialForm } from "@/components/shared/credential-form";
import { describedBy, FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GoogleButton, LegalLink, OrDivider, PasswordInput } from "@/features/auth/auth-inputs";
import { CAPTCHA_FAILED, useCaptcha } from "@/features/auth/captcha";
import { EmailSentPanel, ResendButton, sendAuthEmail } from "@/features/auth/email-sent";
import {
  CALLBACK_ERRORS,
  CALLBACK_NOTICES,
  callbackUrl,
  oauthErrorCode,
} from "@/features/auth/oauth";
import {
  FormError,
  FormNotice,
  OFFLINE,
  SubmitButton,
  TOO_MANY,
  useSingleFlight,
} from "@/features/auth/form-kit";
import { NewPasswordFields } from "@/features/auth/password-fields";
import { markPasswordPolicyUpgrade } from "@/features/auth/password-policy-notice";
import { microsoftLoginEnabled } from "@/lib/env/public";
import { PRIVACY_PATH, TERMS_PATH, TERMS_VERSION } from "@/lib/legal";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/client";
import {
  emailOnlySchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  type EmailOnlyValues,
  type LoginValues,
  type ResetPasswordValues,
  type SignupValues,
} from "@/lib/validation/auth";

/**
 * The answer to every failed password sign-in: a wrong password, an unknown address, and an
 * account whose password sign-in is paused after repeated failures (the Password Verification
 * Attempt hook) all look the same, so the answer never reveals whether an account exists.
 */
export const INVALID_LOGIN =
  "Email or password is incorrect. After repeated failed attempts, sign-in is paused for up to 15 minutes.";

/**
 * Email/password authentication through Supabase Auth in the browser (the SSR client stores
 * the session in cookies the server can verify). Messages never reveal whether an account
 * exists, provider error text is never shown, and every submit is guarded against repeats.
 */

function MicrosoftButton({ next }: { next: string }) {
  const [error, setError] = useState<string | null>(null);
  if (!microsoftLoginEnabled()) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 w-full gap-2.5 text-[15px] font-medium"
        onClick={async () => {
          const { error: e } = await createClient().auth.signInWithOAuth({
            provider: "azure",
            options: { scopes: "email openid profile", redirectTo: callbackUrl(next, "oauth") },
          });
          if (e) setError("Microsoft sign-in is unavailable right now.");
        }}
      >
        <svg aria-hidden viewBox="0 0 21 21" className="size-[17px]">
          <path fill="#f25022" d="M1 1h9v9H1z" />
          <path fill="#7fba00" d="M11 1h9v9h-9z" />
          <path fill="#00a4ef" d="M1 11h9v9H1z" />
          <path fill="#ffb900" d="M11 11h9v9h-9z" />
        </svg>
        Continue with Microsoft
      </Button>
      <FormError message={error} />
    </>
  );
}

/** Third-party sign-in options above the email form. */
function ProviderButtons({ next }: { next: string }) {
  return (
    <>
      <div className="grid gap-3">
        <GoogleButton next={next} />
        <MicrosoftButton next={next} />
      </div>
      <OrDivider />
    </>
  );
}

function signupLink(next: string) {
  return `/signup${next !== "/app" ? `?next=${encodeURIComponent(next)}` : ""}`;
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [error, setError] = useState<string | null>(() => {
    let code = params.get("error") ?? "";
    // Supabase Auth may report an OAuth failure in the URL fragment, which only the browser
    // sees; use it to tell a cancellation apart from other failures. (This form renders
    // only in the browser: it reads search params inside a Suspense boundary.)
    if (code === "oauth" && typeof window !== "undefined") {
      const hash = new URLSearchParams(window.location.hash.slice(1));
      code = oauthErrorCode(hash.get("error"), hash.get("error_code")) ?? code;
    }
    return CALLBACK_ERRORS[code] ?? null;
  });
  const [notice] = useState<string | null>(CALLBACK_NOTICES[params.get("notice") ?? ""] ?? null);
  const [unverified, setUnverified] = useState<string | null>(null);
  // Drop provider error details from the address bar once they have been read.
  useEffect(() => {
    if (/(^#|&)error/.test(window.location.hash))
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });
  const err = form.formState.errors;
  const [once, submitting] = useSingleFlight();
  const captcha = useCaptcha("login");

  const onSubmit = once(async (v: LoginValues) => {
    setError(null);
    setUnverified(null);
    try {
      const db = createClient();
      const { data: signedIn, error: e } = await db.auth.signInWithPassword({
        ...v,
        options: captcha.options,
      });
      captcha.reset();
      if (e) {
        if (e.code === "email_not_confirmed") setUnverified(v.email);
        else
          setError(
            e.code === "captcha_failed"
              ? CAPTCHA_FAILED
              : e.status === 429
                ? TOO_MANY
                : e.status && e.status >= 500
                  ? "Sign-in is temporarily unavailable. Try again shortly."
                  : INVALID_LOGIN,
          );
        return;
      }
      // A password set under the earlier policy still signs in; ask for a new one (OD-04).
      if (signedIn?.weakPassword) markPasswordPolicyUpgrade();
      // Second step for accounts with an authenticator (accounts that must set one up are
      // sent there by the app layout); this keeps the page the user was going to.
      const { data: aal } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
        router.replace(`/mfa?next=${encodeURIComponent(next)}`);
        router.refresh();
        return;
      }
    } catch {
      setError(OFFLINE);
      return;
    }
    router.replace(next);
    router.refresh();
  });

  return (
    <div className="grid gap-5">
      <ProviderButtons next={next} />
      <CredentialForm
        onSubmit={form.handleSubmit(onSubmit)}
        className="grid gap-4"
        noScriptMessage="JavaScript is required to sign in."
      >
        <FormNotice message={notice} />
        <FormError message={error} />
        {unverified && (
          <div
            role="alert"
            className="grid gap-3 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-3 text-sm"
          >
            <p>
              Verify your email address first. Open the link we sent to{" "}
              <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere]">
                {unverified}
              </span>
              , or get a new one.
            </p>
            <ResendButton
              kind="signup"
              email={unverified}
              next={next === "/app" ? "/onboarding" : next}
              initialCooldown={0}
              label="Resend verification email"
            />
          </div>
        )}
        <FormField label="Email address" htmlFor="email" error={err.email?.message}>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@example.com"
            {...describedBy("email", err.email?.message)}
            {...form.register("email")}
          />
        </FormField>
        <FormField label="Password" htmlFor="password" error={err.password?.message}>
          <PasswordInput
            id="password"
            autoComplete="current-password"
            placeholder="Enter your password"
            {...describedBy("password", err.password?.message)}
            {...form.register("password")}
          />
        </FormField>
        <div className="-mt-2 text-right text-sm">
          <Link
            href="/forgot-password"
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        {captcha.element}
        <SubmitButton
          pending={submitting || form.formState.isSubmitting}
          disabled={!captcha.ready}
          idle="Sign in"
          busy="Signing in…"
        />
      </CredentialForm>
      <p className="text-center text-sm text-muted-foreground">
        New to CloudLedger?{" "}
        <Link
          href={signupLink(next)}
          className="text-primary underline underline-offset-2 hover:decoration-2"
        >
          Create an account
        </Link>
      </p>
    </div>
  );
}

export function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"), "/onboarding");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    mode: "onTouched",
    defaultValues: { fullName: "", email: "", password: "", confirm: "", acceptTerms: false },
  });
  const err = form.formState.errors;
  const [password, confirm, fullName, email] = useWatch({
    control: form.control,
    name: ["password", "confirm", "fullName", "email"],
  });
  const [once, submitting] = useSingleFlight();
  const captcha = useCaptcha("signup");

  const onSubmit = once(async (v: SignupValues) => {
    setError(null);
    try {
      const { data, error: e } = await createClient().auth.signUp({
        email: v.email,
        password: v.password,
        options: {
          data: { full_name: v.fullName, terms_version: TERMS_VERSION },
          emailRedirectTo: callbackUrl(next, "signup"),
          ...captcha.options,
        },
      });
      captcha.reset();
      if (e) {
        // An existing address gets the same "check your email" answer (no enumeration).
        if (e.code === "user_already_exists" || e.code === "email_exists") setSentTo(v.email);
        else
          setError(
            e.code === "weak_password"
              ? "Choose a stronger password that meets every requirement below."
              : e.code === "captcha_failed"
                ? CAPTCHA_FAILED
                : e.status === 429
                  ? TOO_MANY
                  : e.code === "signup_disabled"
                    ? "New registrations are closed right now."
                    : "The account could not be created. Try again.",
          );
        return;
      }
      if (data.session) {
        router.replace(next);
        router.refresh();
      } else {
        setSentTo(v.email);
      }
    } catch {
      setError(OFFLINE);
    }
  });

  if (sentTo)
    return (
      <EmailSentPanel
        kind="signup"
        email={sentTo}
        next={next}
        onChangeEmail={() => {
          setSentTo(null);
          form.reset({ ...form.getValues(), password: "", confirm: "" });
        }}
      />
    );

  return (
    <div className="grid gap-5">
      <ProviderButtons next={next} />
      <CredentialForm
        onSubmit={form.handleSubmit(onSubmit)}
        className="grid gap-4"
        noScriptMessage="JavaScript is required to create an account."
      >
        <FormError message={error} />
        <FormField label="Full name" htmlFor="fullName" error={err.fullName?.message}>
          <Input
            id="fullName"
            autoComplete="name"
            placeholder="Jane Smith"
            {...describedBy("fullName", err.fullName?.message)}
            {...form.register("fullName")}
          />
        </FormField>
        <FormField label="Email address" htmlFor="email" error={err.email?.message}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@example.com"
            {...describedBy("email", err.email?.message)}
            {...form.register("email")}
          />
        </FormField>
        <NewPasswordFields
          password={password ?? ""}
          confirm={confirm ?? ""}
          passwordField={form.register("password", {
            // Re-check the confirmation as the password changes.
            onChange: () => form.formState.touchedFields.confirm && void form.trigger("confirm"),
          })}
          confirmField={form.register("confirm")}
          errors={{ password: err.password?.message, confirm: err.confirm?.message }}
          context={[fullName ?? "", email ?? ""]}
        />
        <div className="grid gap-1.5">
          <label htmlFor="acceptTerms" className="flex items-start gap-2.5 text-sm leading-snug">
            <input
              id="acceptTerms"
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 cursor-pointer rounded accent-primary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              {...describedBy("acceptTerms", err.acceptTerms?.message)}
              {...form.register("acceptTerms")}
            />
            <span>
              I agree to the <LegalLink href={TERMS_PATH}>Terms of Service</LegalLink> and{" "}
              <LegalLink href={PRIVACY_PATH}>Privacy Policy</LegalLink>.
            </span>
          </label>
          {err.acceptTerms?.message && (
            <p id="acceptTerms-error" role="alert" className="text-xs text-danger">
              {err.acceptTerms.message}
            </p>
          )}
        </div>
        {captcha.element}
        <SubmitButton
          pending={submitting || form.formState.isSubmitting}
          disabled={!captcha.ready}
          idle="Create account"
          busy="Creating account…"
        />
        <p className="text-center text-xs text-muted-foreground">
          CloudLedger only ever reads from your cloud accounts.
        </p>
      </CredentialForm>
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link
          href={`/login${next !== "/onboarding" ? `?next=${encodeURIComponent(next)}` : ""}`}
          className="text-primary underline underline-offset-2 hover:decoration-2"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}

const RECOVERY_ERRORS: Record<string, string> = {
  link: "That reset link is invalid, has expired or was already used. Request a new one below.",
  browser:
    "Open the reset link in the same browser where you requested it, or request a new link below.",
  session: "Your reset session has expired. Request a new link below.",
};

/** Email-only form that sends a verification or reset email and then shows "check your email". */
function EmailRequestForm({
  kind,
  next,
  initialError,
  submitLabel,
  busyLabel,
  backLink,
  noScriptMessage,
}: {
  kind: "signup" | "recovery";
  next: string;
  initialError: string | null;
  submitLabel: string;
  busyLabel: string;
  backLink: { href: string; label: string };
  noScriptMessage: string;
}) {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const form = useForm<EmailOnlyValues>({
    resolver: zodResolver(emailOnlySchema),
    defaultValues: { email: "" },
  });
  const [once, submitting] = useSingleFlight();
  const captcha = useCaptcha(kind === "signup" ? "resend" : "recovery");
  const onSubmit = once(async (v: EmailOnlyValues) => {
    setError(null);
    const res = await sendAuthEmail(kind, v.email, next, captcha.options);
    captcha.reset();
    // Same answer whether or not the account exists; only rate limits and outages differ.
    if (res.ok) setSentTo(v.email);
    else setError(res.message);
  });

  if (sentTo)
    return (
      <EmailSentPanel
        kind={kind}
        email={sentTo}
        next={next}
        onChangeEmail={() => setSentTo(null)}
      />
    );

  const emailError = form.formState.errors.email?.message;
  return (
    <CredentialForm
      onSubmit={form.handleSubmit(onSubmit)}
      className="grid gap-4"
      noScriptMessage={noScriptMessage}
    >
      <FormError message={error} />
      <FormField label="Email address" htmlFor="email" error={emailError}>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="you@example.com"
          {...describedBy("email", emailError)}
          {...form.register("email")}
        />
      </FormField>
      {captcha.element}
      <SubmitButton
        pending={submitting || form.formState.isSubmitting}
        disabled={!captcha.ready}
        idle={submitLabel}
        busy={busyLabel}
      />
      <p className="text-center text-sm">
        <Link
          href={backLink.href}
          className="font-medium text-primary underline-offset-2 hover:underline"
        >
          {backLink.label}
        </Link>
      </p>
    </CredentialForm>
  );
}

/** Server-rendered (no search params read here), so the page works before hydration. */
export function ForgotPasswordForm({ error }: { error?: string | null }) {
  return (
    <EmailRequestForm
      kind="recovery"
      next="/reset-password"
      initialError={RECOVERY_ERRORS[error ?? ""] ?? null}
      submitLabel="Send reset link"
      busyLabel="Sending…"
      backLink={{ href: "/login", label: "Back to sign in" }}
      noScriptMessage="JavaScript is required to request a reset link."
    />
  );
}

/** Request a new verification email (expired link, or coming from sign-in). */
export function ResendVerificationForm({
  error,
  next: rawNext,
}: {
  error?: string | null;
  next?: string | null;
}) {
  const next = safeNext(rawNext, "/onboarding");
  return (
    <EmailRequestForm
      kind="signup"
      next={next}
      initialError={
        error === "link"
          ? "That verification link is invalid, has expired or was already used. If you already verified your email, sign in; otherwise request a new link."
          : null
      }
      submitLabel="Send verification link"
      busyLabel="Sending…"
      backLink={{
        href: `/login${next !== "/onboarding" ? `?next=${encodeURIComponent(next)}` : ""}`,
        label: "Back to sign in",
      }}
      noScriptMessage="JavaScript is required to request a verification email."
    />
  );
}

export function ResetPasswordForm({ email }: { email: string }) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<React.ReactNode>(null);
  const form = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    mode: "onTouched",
    defaultValues: { password: "", confirm: "" },
  });
  const err = form.formState.errors;
  const [password, confirm] = useWatch({ control: form.control, name: ["password", "confirm"] });
  const [once, submitting] = useSingleFlight();
  const router = useRouter();

  // The unusable recovery session is ended first: while it exists, the auth pages send a
  // signed-in visitor into the app instead of to the reset request form.
  const requestNewLink = async () => {
    try {
      await createClient().auth.signOut({ scope: "local" });
    } catch {
      // Offline: the cookies are cleared by the next successful sign-in or reset instead.
    }
    router.replace("/forgot-password?error=session");
    router.refresh();
  };

  const onSubmit = once(async (v: ResetPasswordValues) => {
    setError(null);
    try {
      const { error: e } = await createClient().auth.updateUser({ password: v.password });
      if (e) {
        setError(
          e.code === "same_password" ? (
            "Choose a password different from your current one."
          ) : e.code === "weak_password" ? (
            "Choose a stronger password that meets every requirement below."
          ) : e.code === "insufficient_aal" ? (
            // The account has an authenticator: Supabase Auth changes its password only from
            // an aal2 session. The page sends such sessions to /mfa first; this covers a
            // session that changed while the page was open.
            <>
              Confirm with your authenticator app before choosing a new password.{" "}
              <Link href="/mfa?next=%2Freset-password" className="underline underline-offset-2">
                Continue to two-step verification
              </Link>
              .
            </>
          ) : isAuthSessionMissingError(e) ||
            e.status === 401 ||
            e.status === 403 ||
            e.code === "session_not_found" ||
            e.code === "current_password_required" ||
            e.code === "reauthentication_needed" ? (
            <>
              Your reset session has expired.{" "}
              <button
                type="button"
                onClick={requestNewLink}
                className="underline underline-offset-2"
              >
                Request a new link
              </button>
              .
            </>
          ) : (
            "The password could not be changed. Try again or request a new reset link."
          ),
        );
        return;
      }
      setDone(true);
    } catch {
      setError(OFFLINE);
    }
  });

  if (done)
    return (
      <div className="grid gap-6">
        <div role="status" className="grid justify-items-center gap-3 text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-success-soft text-success">
            <CheckCircle2 aria-hidden className="size-7" />
          </span>
          <h2 className="text-lg font-semibold tracking-tight">Password updated</h2>
          <p className="text-[15px] text-muted-foreground">
            Your new password is set and you are signed in. Use it next time you sign in.
          </p>
        </div>
        <Button asChild className="h-11">
          <Link href="/app">Continue to CloudLedger</Link>
        </Button>
      </div>
    );

  return (
    <CredentialForm
      onSubmit={form.handleSubmit(onSubmit)}
      className="grid gap-4"
      noScriptMessage="JavaScript is required to set a new password."
    >
      {/* Lets password managers file the new password under the right account. */}
      <input
        type="email"
        name="username"
        autoComplete="username"
        value={email}
        readOnly
        hidden
        aria-hidden
      />
      {error && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      <NewPasswordFields
        password={password ?? ""}
        confirm={confirm ?? ""}
        passwordField={form.register("password", {
          onChange: () => form.formState.touchedFields.confirm && void form.trigger("confirm"),
        })}
        confirmField={form.register("confirm")}
        errors={{ password: err.password?.message, confirm: err.confirm?.message }}
        passwordLabel="New password"
        context={[email]}
      />
      <SubmitButton
        pending={submitting || form.formState.isSubmitting}
        idle="Update password"
        busy="Updating password…"
      />
    </CredentialForm>
  );
}
