"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { MailCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { CredentialForm } from "@/components/shared/credential-form";
import { FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GoogleButton, OrDivider, PasswordInput } from "@/features/auth/auth-inputs";
import { CALLBACK_ERRORS, callbackUrl, oauthErrorCode } from "@/features/auth/oauth";
import { microsoftLoginEnabled } from "@/lib/env/public";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/client";
import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  type ForgotPasswordValues,
  type LoginValues,
  type ResetPasswordValues,
  type SignupValues,
} from "@/lib/validation/auth";

/**
 * Email/password authentication through Supabase Auth in the browser (the SSR client stores
 * the session in cookies the server can verify). Error messages never reveal whether an
 * account exists.
 */

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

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

/** Third-party sign-in options above the email form (Google is shown but not active yet). */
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

  const onSubmit = async (v: LoginValues) => {
    setError(null);
    const { error: e } = await createClient().auth.signInWithPassword(v);
    if (e) {
      setError(
        e.code === "email_not_confirmed"
          ? "Confirm your email address first — check your inbox for the link."
          : e.status === 429
            ? "Too many attempts. Wait a moment and try again."
            : "Email or password is incorrect.",
      );
      return;
    }
    router.replace(next);
    router.refresh();
  };

  return (
    <div className="grid gap-5">
      <ProviderButtons next={next} />
      <CredentialForm
        onSubmit={form.handleSubmit(onSubmit)}
        className="grid gap-4"
        noScriptMessage="JavaScript is required to sign in."
      >
        <FormError message={error} />
        <FormField label="Email address" htmlFor="email" error={err.email?.message}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            {...form.register("email")}
          />
        </FormField>
        <FormField label="Password" htmlFor="password" error={err.password?.message}>
          <PasswordInput
            id="password"
            autoComplete="current-password"
            placeholder="Enter your password"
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
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Signing in…" : "Sign in"}
        </Button>
      </CredentialForm>
      <p className="text-center text-sm text-muted-foreground">
        New to CloudLedger?{" "}
        <Link
          href={`/signup${next !== "/app" ? `?next=${encodeURIComponent(next)}` : ""}`}
          className="text-primary underline underline-offset-2 hover:decoration-2"
        >
          Create an account
        </Link>
      </p>
    </div>
  );
}

function CheckEmail({ email, children }: { email: string; children: React.ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 text-center" role="status">
      <MailCheck aria-hidden className="size-10 text-primary" />
      <p className="font-medium">Check your inbox</p>
      <p className="text-sm text-muted-foreground">
        If <span className="font-medium text-foreground">{email}</span> {children}
      </p>
      <Button asChild variant="outline" className="mt-2">
        <Link href="/login">Back to sign in</Link>
      </Button>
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
    defaultValues: { fullName: "", email: "", password: "" },
  });
  const err = form.formState.errors;

  const onSubmit = async (v: SignupValues) => {
    setError(null);
    const { data, error: e } = await createClient().auth.signUp({
      email: v.email,
      password: v.password,
      options: { data: { full_name: v.fullName }, emailRedirectTo: callbackUrl(next) },
    });
    if (e) {
      setError(
        e.code === "weak_password"
          ? "Choose a stronger password."
          : e.status === 429
            ? "Too many attempts. Wait a moment and try again."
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
  };

  if (sentTo)
    return (
      <CheckEmail email={sentTo}>
        can be registered, we sent a confirmation link to it. Open it to finish signing up.
      </CheckEmail>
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
            {...form.register("fullName")}
          />
        </FormField>
        <FormField label="Email address" htmlFor="email" error={err.email?.message}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            {...form.register("email")}
          />
        </FormField>
        <FormField
          label="Password"
          htmlFor="password"
          error={err.password?.message}
          hint="10+ characters with upper and lower case letters and a digit"
        >
          <PasswordInput
            id="password"
            autoComplete="new-password"
            placeholder="Create a password"
            {...form.register("password")}
          />
        </FormField>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Creating account…" : "Create account"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          CloudLedger only ever reads from your cloud accounts.
        </p>
      </CredentialForm>
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link
          href="/login"
          className="text-primary underline underline-offset-2 hover:decoration-2"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}

export function ForgotPasswordForm() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });

  const onSubmit = async (v: ForgotPasswordValues) => {
    setError(null);
    const { error: e } = await createClient().auth.resetPasswordForEmail(v.email, {
      redirectTo: callbackUrl("/reset-password"),
    });
    // Same response whether or not the account exists.
    if (e?.status === 429) setError("Too many requests. Wait a moment and try again.");
    else setSentTo(v.email);
  };

  if (sentTo)
    return (
      <CheckEmail email={sentTo}>
        belongs to an account, we sent a link to reset the password.
      </CheckEmail>
    );

  return (
    <CredentialForm
      onSubmit={form.handleSubmit(onSubmit)}
      className="grid gap-4"
      noScriptMessage="JavaScript is required to request a reset link."
    >
      <FormError message={error} />
      <FormField label="Email address" htmlFor="email" error={form.formState.errors.email?.message}>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          {...form.register("email")}
        />
      </FormField>
      <Button type="submit" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? "Sending…" : "Send reset link"}
      </Button>
      <p className="text-center text-sm">
        <Link href="/login" className="font-medium text-primary underline-offset-2 hover:underline">
          Back to sign in
        </Link>
      </p>
    </CredentialForm>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: "", confirm: "" },
  });
  const err = form.formState.errors;

  const onSubmit = async (v: ResetPasswordValues) => {
    setError(null);
    const { error: e } = await createClient().auth.updateUser({ password: v.password });
    if (e) {
      setError(
        e.code === "same_password"
          ? "Choose a password different from the current one."
          : "The password could not be changed. Request a new reset link.",
      );
      return;
    }
    router.replace("/app");
    router.refresh();
  };

  return (
    <CredentialForm
      onSubmit={form.handleSubmit(onSubmit)}
      className="grid gap-4"
      noScriptMessage="JavaScript is required to set a new password."
    >
      <FormError message={error} />
      <FormField
        label="New password"
        htmlFor="password"
        error={err.password?.message}
        hint="10+ characters with upper and lower case letters and a digit"
      >
        <PasswordInput
          id="password"
          autoComplete="new-password"
          placeholder="Create a new password"
          {...form.register("password")}
        />
      </FormField>
      <FormField label="Confirm password" htmlFor="confirm" error={err.confirm?.message}>
        <PasswordInput
          id="confirm"
          autoComplete="new-password"
          placeholder="Repeat the new password"
          {...form.register("confirm")}
        />
      </FormField>
      <Button type="submit" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? "Saving…" : "Set new password"}
      </Button>
    </CredentialForm>
  );
}
