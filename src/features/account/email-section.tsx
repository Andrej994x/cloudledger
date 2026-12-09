"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { MailCheck } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { describedBy, FormField } from "@/components/shared/form-field";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  FormError,
  FormNotice,
  OFFLINE,
  SubmitButton,
  useSingleFlight,
} from "@/features/auth/form-kit";
import { callbackUrl, retryAfterSeconds } from "@/features/auth/oauth";
import { createClient } from "@/lib/supabase/client";
import { changeEmailSchema, type ChangeEmailValues } from "@/lib/validation/account";
import { useRefreshAccount, type AccountInfo } from "./use-account";

export const SETTINGS_PATH = "/app/settings?tab=profile";

/**
 * Email change through Supabase Auth. With secure email change (`double_confirm_changes`)
 * a link goes to both the current and the new address, and the email changes only after
 * both are opened; the profile copy follows through a database trigger.
 */
export function EmailSection({ account }: { account: AccountInfo }) {
  const refresh = useRefreshAccount();
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [once, pending] = useSingleFlight();
  const form = useForm<ChangeEmailValues>({
    resolver: zodResolver(changeEmailSchema(account.email)),
    mode: "onTouched",
    defaultValues: { email: "" },
  });
  const fieldError = form.formState.errors.email?.message;
  const pendingEmail = sentTo ?? account.newEmail;

  const onSubmit = once(async (v: ChangeEmailValues) => {
    setError(null);
    try {
      const { error: e } = await createClient().auth.updateUser(
        { email: v.email },
        { emailRedirectTo: callbackUrl(SETTINGS_PATH, "email_change") },
      );
      if (e) {
        setError(
          e.code === "email_exists"
            ? "That email address is already used by another account."
            : e.code === "over_email_send_rate_limit" || e.status === 429
              ? `Wait ${retryAfterSeconds(e.message)} seconds before requesting another email.`
              : e.code === "email_address_invalid" || e.code === "validation_failed"
                ? "Enter a valid email address, like name@example.com."
                : e.status === 401 || e.code === "session_not_found"
                  ? "Your session has expired. Sign in again to change your email."
                  : "The email change could not be started. Try again.",
        );
        return;
      }
      setSentTo(v.email);
      form.reset({ email: "" });
      void refresh();
    } catch {
      setError(OFFLINE);
    }
  });

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Email address</CardTitle>
          <CardDescription>Used to sign in and for notifications.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere]">
            {account.email}
          </span>
          {account.emailConfirmed ? (
            <Badge variant="success">Verified</Badge>
          ) : (
            <Badge variant="warning">Not verified</Badge>
          )}
        </div>
        {pendingEmail && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md bg-info-soft px-3 py-2 text-sm text-info"
          >
            <MailCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
            <p>
              Change to{" "}
              <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere]">
                {pendingEmail}
              </span>{" "}
              is waiting for confirmation. Open the links we sent to both your current and your new
              address; your email changes after both are confirmed.
            </p>
          </div>
        )}
        {sentTo && <FormNotice message="Confirmation emails sent." />}
        <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
          <FormError message={error} />
          <FormField
            label="New email address"
            htmlFor="new-email"
            error={fieldError}
            hint="We will email both addresses to confirm the change."
          >
            <Input
              id="new-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              spellCheck={false}
              className="sm:max-w-sm"
              {...describedBy("new-email", fieldError, !fieldError && "new-email-hint")}
              {...form.register("email")}
            />
          </FormField>
          <div>
            <SubmitButton pending={pending} idle="Change email" busy="Sending confirmation…" />
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
