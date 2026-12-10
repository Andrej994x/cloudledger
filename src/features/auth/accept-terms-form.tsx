"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, OFFLINE, SubmitButton, useSingleFlight } from "@/features/auth/form-kit";
import { LegalLink } from "@/features/auth/auth-inputs";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { acceptTerms } from "@/server/terms-actions";

/** Unchecked box + Accept; continues only after the database recorded the acceptance. */
export function AcceptTermsForm({ next }: { next: string }) {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [once, pending] = useSingleFlight();

  const onSubmit = once(async () => {
    setError(null);
    if (!checked) {
      setError("Tick the box to accept the Terms of Service and Privacy Policy.");
      return;
    }
    try {
      const res = await acceptTerms(true);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.replace(next);
      router.refresh();
    } catch {
      setError(OFFLINE);
    }
  });

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit();
      }}
      className="grid gap-4"
    >
      <FormError message={error} />
      <label htmlFor="acceptTerms" className="flex items-start gap-2.5 text-sm leading-snug">
        <input
          id="acceptTerms"
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 cursor-pointer rounded accent-primary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        />
        <span>
          I agree to the <LegalLink href={TERMS_PATH}>Terms of Service</LegalLink> and{" "}
          <LegalLink href={PRIVACY_PATH}>Privacy Policy</LegalLink>.
        </span>
      </label>
      <SubmitButton pending={pending} idle="Accept and continue" busy="Saving…" />
    </form>
  );
}
