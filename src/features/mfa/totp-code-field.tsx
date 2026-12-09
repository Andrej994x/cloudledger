"use client";

import { describedBy, FormField } from "@/components/shared/form-field";
import { Input } from "@/components/ui/input";
import { normalizeTotpCode } from "./mfa-messages";

/** Six-digit authenticator code. */
export function TotpCodeField({
  id,
  value,
  onChange,
  error,
  hint = "Enter the 6-digit code shown in your authenticator app.",
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: string;
  autoFocus?: boolean;
}) {
  return (
    <FormField label="Authentication code" htmlFor={id} error={error ?? undefined} hint={hint}>
      <Input
        id={id}
        name="totp"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]*"
        maxLength={7}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(normalizeTotpCode(e.target.value))}
        className="w-40 font-mono text-base tracking-[0.3em]"
        {...describedBy(id, error ?? undefined, !error && `${id}-hint`)}
      />
    </FormField>
  );
}
