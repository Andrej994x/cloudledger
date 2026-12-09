"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { LoadingBlock } from "@/components/shared/states";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FormError, SubmitButton, useSingleFlight } from "@/features/auth/form-kit";
import { createClient } from "@/lib/supabase/client";
import { isCompleteTotpCode, mfaErrorMessage } from "./mfa-messages";
import { TotpCodeField } from "./totp-code-field";

export interface VerifiedFactor {
  id: string;
  name: string;
}

export const FACTORS_QUERY_KEY = ["mfa-factors"] as const;

/** Verified authenticator apps of the signed-in user (Supabase Auth). */
export function useVerifiedFactors() {
  return useQuery({
    queryKey: FACTORS_QUERY_KEY,
    queryFn: async (): Promise<VerifiedFactor[]> => {
      const { data, error } = await createClient().auth.mfa.listFactors();
      if (error) throw error;
      return data.totp
        .filter((f) => f.status === "verified")
        .map((f) => ({ id: f.id, name: f.friendly_name || "Authenticator app" }));
    },
    staleTime: 30_000,
  });
}

/**
 * Asks for a code from one of the user's authenticator apps and verifies it (challenge +
 * verify). Supabase Auth then issues an aal2 session with a fresh `totp` entry in `amr`.
 */
export function VerifyTotpForm({
  idPrefix,
  submitLabel = "Verify",
  onVerified,
  autoFocus = true,
}: {
  idPrefix: string;
  submitLabel?: string;
  onVerified: () => void | Promise<void>;
  autoFocus?: boolean;
}) {
  const factors = useVerifiedFactors();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [once, pending] = useSingleFlight();

  if (factors.isPending) return <LoadingBlock rows={2} />;
  if (factors.isError || !factors.data?.length)
    return <FormError message="Your authenticator apps could not be loaded. Reload the page." />;

  const selected = factorId ?? factors.data[0]!.id;
  const submit = once(async () => {
    setError(null);
    if (!isCompleteTotpCode(code)) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    try {
      const { error: e } = await createClient().auth.mfa.challengeAndVerify({
        factorId: selected,
        code,
      });
      if (e) {
        setCode("");
        setError(mfaErrorMessage(e));
        return;
      }
    } catch {
      setError(mfaErrorMessage(null));
      return;
    }
    await onVerified();
  });

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {factors.data.length > 1 && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-factor`}>Authenticator</Label>
          <Select value={selected} onValueChange={setFactorId}>
            <SelectTrigger id={`${idPrefix}-factor`} className="w-full sm:w-72">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {factors.data.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <TotpCodeField
        id={`${idPrefix}-code`}
        value={code}
        onChange={setCode}
        error={error}
        autoFocus={autoFocus}
      />
      <div>
        <SubmitButton pending={pending} idle={submitLabel} busy="Verifying…" />
      </div>
    </form>
  );
}
