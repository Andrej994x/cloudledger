"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { describedBy, FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { GoogleIcon, PasswordInput } from "@/features/auth/auth-inputs";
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
import { isRecentlyAuthenticated } from "@/lib/account/reauth";
import { googleLoginEnabled } from "@/lib/env/public";
import { createClient } from "@/lib/supabase/client";
import {
  changePasswordSchema,
  setPasswordSchema,
  verificationCodeSchema,
  type ChangePasswordValues,
  type SetPasswordValues,
} from "@/lib/validation/account";
import { SETTINGS_PATH } from "./email-section";
import { startGoogleReauth } from "./google-reauth";
import { useRefreshAccount, type AccountInfo } from "./use-account";

/**
 * Password change and first password. Supabase Auth verifies the current password
 * (`require_current_password`) and asks for an emailed code when the session is older than
 * 24 hours (`secure_password_change`). An account without a password (Google only)
 * confirms with Google before choosing one.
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
 * First password for an account that signs in with Google only. Google-linked accounts
 * confirm their identity with a fresh Google sign-in first; Supabase Auth additionally asks
 * for an emailed code whenever the session is older than 24 hours.
 */
function SetPasswordForm({ account }: { account: AccountInfo }) {
  const refresh = useRefreshAccount();
  const email = account.email;
  const [error, setError] = useState<string | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [once, pending] = useSingleFlight();
  const [reauthOnce, redirecting] = useSingleFlight();
  const form = useForm<SetPasswordValues>({
    resolver: zodResolver(setPasswordSchema),
    mode: "onTouched",
    defaultValues: { password: "", confirm: "" },
  });
  const err = form.formState.errors;
  const [password, confirm] = useWatch({ control: form.control, name: ["password", "confirm"] });
  const viaGoogle = googleLoginEnabled() && account.identities.some((i) => i.provider === "google");
  const confirmed = isRecentlyAuthenticated([{ timestamp: account.lastSignInAt ?? undefined }]);

  const confirmWithGoogle = reauthOnce(async () => {
    setError(null);
    setError(await startGoogleReauth(account.id, SETTINGS_PATH));
  });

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
      const { error: e } = await createClient().auth.updateUser({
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

  if (viaGoogle && !confirmed)
    return (
      <div className="grid max-w-md gap-3">
        <FormError message={error} />
        <p className="text-sm text-muted-foreground">
          First, confirm it is you by signing in with Google again. You come back here to choose
          your password.
        </p>
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() => void confirmWithGoogle()}
            disabled={redirecting}
            aria-busy={redirecting || undefined}
          >
            {redirecting ? <Loader2 aria-hidden className="animate-spin" /> : <GoogleIcon />}
            {redirecting ? "Redirecting…" : "Confirm with Google"}
          </Button>
        </div>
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
