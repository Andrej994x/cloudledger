"use client";

import { Check, Circle, X } from "lucide-react";
import type { UseFormRegisterReturn } from "react-hook-form";
import { describedBy, FormField } from "@/components/shared/form-field";
import { PasswordInput } from "@/features/auth/auth-inputs";
import { cn } from "@/lib/utils";
import { PASSWORD_RULES, passwordStrength } from "@/lib/validation/password";

/** Live checklist of the password policy. Each item says whether it is met. */
export function PasswordRequirements({ id, password }: { id: string; password: string }) {
  return (
    <ul id={id} aria-label="Password requirements" className="grid gap-1 sm:grid-cols-2">
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password);
        return (
          <li
            key={rule.id}
            data-met={met}
            className={cn(
              "flex items-center gap-1.5 text-xs transition-colors duration-200",
              met ? "text-success" : "text-muted-foreground",
            )}
          >
            {met ? (
              <Check aria-hidden className="size-3.5 shrink-0" />
            ) : (
              <Circle aria-hidden className="size-3 shrink-0 opacity-60" />
            )}
            {rule.label}
            <span className="sr-only">{met ? " (done)" : " (not yet)"}</span>
          </li>
        );
      })}
    </ul>
  );
}

const BAR = ["bg-danger", "bg-danger", "bg-warning", "bg-primary", "bg-success"] as const;
const TEXT = [
  "text-danger",
  "text-danger",
  "text-warning",
  "text-primary",
  "text-success",
] as const;

/** Four-segment strength meter with a label and one suggestion. */
export function PasswordStrengthMeter({
  id,
  password,
  context,
}: {
  id: string;
  password: string;
  context?: string[];
}) {
  const s = passwordStrength(password, context);
  const filled = password ? Math.max(1, s.score) : 0;
  return (
    <div id={id} className="grid gap-1.5">
      <div aria-hidden className="grid grid-cols-4 gap-1">
        {[1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={cn(
              "h-1 rounded-full transition-colors duration-300",
              i <= filled ? BAR[s.score] : "bg-muted",
            )}
          />
        ))}
      </div>
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
        <span>
          Strength:{" "}
          <span className={cn("font-medium", password ? TEXT[s.score] : undefined)}>
            {password ? s.label : "—"}
          </span>
        </span>
        {password && s.hint && <span>{s.hint}</span>}
      </p>
    </div>
  );
}

/**
 * New password + confirmation, with show/hide on both, the live requirements checklist, a
 * strength meter and a live match status. Used by sign-up and password reset so both apply
 * the same policy (`passwordSchema`).
 */
export function NewPasswordFields({
  password,
  confirm,
  passwordField,
  confirmField,
  errors,
  passwordLabel = "Password",
  context,
}: {
  password: string;
  confirm: string;
  passwordField: UseFormRegisterReturn;
  confirmField: UseFormRegisterReturn;
  errors: { password?: string; confirm?: string };
  passwordLabel?: string;
  context?: string[];
}) {
  const match = confirm.length > 0 && confirm === password;
  return (
    <>
      <FormField label={passwordLabel} htmlFor="password" error={errors.password}>
        <PasswordInput
          id="password"
          autoComplete="new-password"
          placeholder="Create a password"
          {...describedBy(
            "password",
            errors.password,
            "password-requirements",
            "password-strength",
          )}
          {...passwordField}
        />
        <div className="mt-1 grid gap-2.5">
          <PasswordStrengthMeter id="password-strength" password={password} context={context} />
          <PasswordRequirements id="password-requirements" password={password} />
        </div>
      </FormField>
      <FormField label="Confirm password" htmlFor="confirm" error={errors.confirm}>
        <PasswordInput
          id="confirm"
          autoComplete="new-password"
          placeholder="Repeat the password"
          {...describedBy("confirm", errors.confirm, !errors.confirm && "confirm-status")}
          {...confirmField}
        />
        {!errors.confirm && confirm.length > 0 && (
          <p
            id="confirm-status"
            role="status"
            className={cn(
              "flex items-center gap-1.5 text-xs",
              match ? "text-success" : "text-muted-foreground",
            )}
          >
            {match ? (
              <Check aria-hidden className="size-3.5" />
            ) : (
              <X aria-hidden className="size-3.5" />
            )}
            {match ? "Passwords match" : "Passwords do not match yet"}
          </p>
        )}
      </FormField>
    </>
  );
}
