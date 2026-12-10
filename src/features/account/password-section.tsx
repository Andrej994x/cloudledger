"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { describedBy, FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/features/auth/auth-inputs";
import {
  FormError,
  FormNotice,
  OFFLINE,
  SubmitButton,
  TOO_MANY,
  useSingleFlight,
} from "@/features/auth/form-kit";
import { retryAfterSeconds } from "@/features/auth/oauth";
import { NewPasswordFields } from "@/features/auth/password-fields";
import { isRecentSignInAt, REAUTH_WINDOW_SECONDS } from "@/lib/account/reauth";
import { hasRecentSecondFactor, requestStepUp } from "@/lib/mfa/step-up";
import { createClient } from "@/lib/supabase/client";
import {
  changePasswordSchema,
  setPasswordSchema,
  verificationCodeSchema,
  type ChangePasswordValues,
  type SetPasswordValues,
} from "@/lib/validation/account";
import { EmailCodeConfirm } from "./email-code-confirm";
import { useRefreshAccount, type AccountInfo } from "./use-account";

/**
 * Password change and first password. Supabase Auth verifies the current password
 * (`require_current_password`) and asks for an emailed code when the session is older than
 * 24 hours (`secure_password_change`). An account without a password (Google only)
 * confirms it is the user before choosing one (see SetPasswordForm).
 */
export function PasswordSection({ account }: { account: AccountInfo }) {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{account.hasPassword ? "Password" : "Set a password"}</CardTitle>
          <CardDescription>
            {account.hasPassword
              ? "Change the password you use to sign in with your email address."
              : "You sign in with Google. Add a password to also sign in with your email address."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {account.hasPassword ? (
          <ChangePasswordForm email={account.email} />
        ) : (
          <SetPasswordForm account={account} />
        )}
      </CardContent>
    </Card>
  );
}

type AuthErrorLike = { code?: string; status?: number; message?: string };

/** Sends the reauthentication code; returns an error message or null. */
async function sendCode(): Promise<string | null> {
  try {
    const { error } = await createClient().auth.reauthenticate();
    if (!error) return null;
    if (error.status === 429 || error.code === "over_email_send_rate_limit")
      return `Wait ${retryAfterSeconds(error.message)} seconds before requesting another code.`;
    return "The verification code could not be sent. Try again.";
  } catch {
    return OFFLINE;
  }
}

/** Maps a Supabase Auth password update error onto the form; returns a general message. */
function applyUpdateError<T extends { password: string }>(
  e: AuthErrorLike,
  form: UseFormReturn<T>,
  setCodeError: (m: string) => void,
): string | null {
  const setField = (name: string, message: string) => {
    form.setError(name as never, { message });
    return null;
  };
  switch (e.code) {
    case "current_password_invalid":
    case "current_password_mismatch":
    case "current_password_required":
      return setField("currentPassword", "Your current password is incorrect");
    case "same_password":
      return setField("password", "Choose a password different from your current one");
    case "weak_password":
      return setField("password", "Choose a stronger password that meets every requirement");
    case "reauthentication_not_valid":
      setCodeError("That code is invalid or has expired. Request a new one.");
      return null;
  }
  if (e.status === 429) return TOO_MANY;
  if (e.status === 401 || e.code === "session_not_found")
    return "Your session has expired. Sign in again to change your password.";
  return "The password could not be changed. Try again.";
}

function CodeField({
  email,
  value,
  onChange,
  error,
  onResend,
}: {
  email: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  onResend: () => Promise<void>;
}) {
  const [resending, setResending] = useState(false);
  return (
    <FormField
      label="Verification code"
      htmlFor="reauth-code"
      error={error ?? undefined}
      hint={`Enter the 6-digit code we emailed to ${email}.`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="reauth-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          pattern="[0-9]*"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
          className="w-36 font-mono tracking-[0.3em]"
          {...describedBy("reauth-code", error ?? undefined, !error && "reauth-code-hint")}
        />
        <Button
          type="button"
          variant="link"
          size="sm"
          disabled={resending}
          onClick={async () => {
            setResending(true);
            await onResend();
            setResending(false);
          }}
        >
          {resending ? "Sending…" : "Send a new code"}
        </Button>
      </div>
    </FormField>
  );
}

function UsernameField({ email }: { email: string }) {
  // Lets password managers file the new password under the right account.
  return (
    <input
      type="email"
      name="username"
      autoComplete="username"
      value={email}
      readOnly
      hidden
      aria-hidden
    />
  );
}

function ChangePasswordForm({ email }: { email: string }) {
  const refresh = useRefreshAccount();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [once, pending] = useSingleFlight();
  const form = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    mode: "onTouched",
    defaultValues: { currentPassword: "", password: "", confirm: "" },
  });
  const err = form.formState.errors;
  const [password, confirm] = useWatch({ control: form.control, name: ["password", "confirm"] });

  const onSubmit = once(async (v: ChangePasswordValues) => {
    setError(null);
    setDone(false);
    setCodeError(null);
    let nonce: string | undefined;
    if (needsCode) {
      const parsed = verificationCodeSchema.safeParse(code);
      if (!parsed.success) {
        setCodeError(parsed.error.issues[0]?.message ?? "Enter the code");
        return;
      }
      nonce = parsed.data;
    }
    try {
      const { error: e } = await createClient().auth.updateUser({
        password: v.password,
        current_password: v.currentPassword,
        ...(nonce ? { nonce } : {}),
      });
      if (e) {
        if (e.code === "reauthentication_needed") {
          const sendError = await sendCode();
          if (sendError) setError(sendError);
          else {
            setNeedsCode(true);
            setError("For your security, confirm this change with the code we just emailed you.");
          }
          return;
        }
        setError(applyUpdateError(e, form, setCodeError));
        return;
      }
      form.reset({ currentPassword: "", password: "", confirm: "" });
      setNeedsCode(false);
      setCode("");
      setDone(true);
      toast.success("Password changed");
      void refresh();
    } catch {
      setError(OFFLINE);
    }
  });

  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="grid max-w-md gap-4">
      <UsernameField email={email} />
      <FormError message={error} />
      {done && (
        <FormNotice message="Your password was changed. Use it the next time you sign in." />
      )}
      <FormField
        label="Current password"
        htmlFor="current-password"
        error={err.currentPassword?.message}
      >
        <PasswordInput
          id="current-password"
          autoComplete="current-password"
          {...describedBy("current-password", err.currentPassword?.message)}
          {...form.register("currentPassword")}
        />
      </FormField>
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
      {needsCode && (
        <CodeField
          email={email}
          value={code}
          onChange={setCode}
          error={codeError}
          onResend={async () => setError(await sendCode())}
        />
      )}
      <div>
        <SubmitButton pending={pending} idle="Change password" busy="Changing password…" />
      </div>
    </form>
  );
}

/**
 * First password for an account that signs in with Google only (OD-09). The form first asks
 * for a confirmation that proves the user, not merely a recent Google sign-in: with
 * two-step verification an authenticator code verified within 10 minutes, otherwise a code
 * emailed to the account address (a new `otp` sign-in). What Supabase Auth itself enforces
 * for any client is narrower: a valid session, an authenticator-verified (aal2) session when
 * an authenticator is set up, and an emailed code when the session is older than 24 hours
 * (`secure_password_change`). It cannot require a fresh confirmation from a younger session
 * that calls the Auth API directly; docs/AUTH_FLOWS.md records this provider limitation and
 * the password-changed notification email is the safeguard.
 */
function SetPasswordForm({ account }: { account: AccountInfo }) {
  const refresh = useRefreshAccount();
  const email = account.email;
  const [error, setError] = useState<string | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [once, pending] = useSingleFlight();
  const form = useForm<SetPasswordValues>({
    resolver: zodResolver(setPasswordSchema),
    mode: "onTouched",
    defaultValues: { password: "", confirm: "" },
  });
  const err = form.formState.errors;
  const [password, confirm] = useWatch({ control: form.control, name: ["password", "confirm"] });
  const confirmed = account.mfaRequired || isRecentSignInAt(account.lastSignInAt);

  const onSubmit = once(async (v: SetPasswordValues) => {
    setError(null);
    setCodeError(null);
    let nonce: string | undefined;
    if (needsCode) {
      const parsed = verificationCodeSchema.safeParse(code);
      if (!parsed.success) {
        setCodeError(parsed.error.issues[0]?.message ?? "Enter the code");
        return;
      }
      nonce = parsed.data;
    }
    try {
      const db = createClient();
      if (account.mfaRequired) {
        // A recent authenticator code confirms it is the user; Supabase Auth requires aal2.
        const { data } = await db.auth.getClaims();
        if (!hasRecentSecondFactor(data?.claims) && !(await requestStepUp())) {
          setError("Confirm with a code from your authenticator app to set a password.");
          return;
        }
      }
      const { error: e } = await db.auth.updateUser({
        password: v.password,
        ...(nonce ? { nonce } : {}),
      });
      if (e) {
        if (e.code === "reauthentication_needed") {
          const sendError = await sendCode();
          if (sendError) setError(sendError);
          else {
            setNeedsCode(true);
            setError("For your security, confirm with the code we just emailed you.");
          }
          return;
        }
        setError(applyUpdateError(e, form, setCodeError));
        return;
      }
      toast.success("Password set. You can now sign in with your email address.");
      void refresh();
    } catch {
      setError(OFFLINE);
    }
  });

  if (!confirmed)
    return (
      <div className="max-w-md">
        <EmailCodeConfirm
          email={email}
          intro={`First, confirm it is you with a code we email to ${email}. You then have ${REAUTH_WINDOW_SECONDS / 60} minutes to choose your password.`}
          onConfirmed={async () => {
            setError(null);
            await refresh();
          }}
        />
      </div>
    );

  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="grid max-w-md gap-4">
      <UsernameField email={email} />
      <FormError message={error} />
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
      {needsCode && (
        <CodeField
          email={email}
          value={code}
          onChange={setCode}
          error={codeError}
          onResend={async () => setError(await sendCode())}
        />
      )}
      <div>
        <SubmitButton pending={pending} idle="Set password" busy="Setting password…" />
      </div>
    </form>
  );
}
