"use client";

import { Copy, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormError, SubmitButton, useSingleFlight } from "@/features/auth/form-kit";
import { createClient } from "@/lib/supabase/client";
import { formatSetupKey, isCompleteTotpCode, mfaErrorMessage, TOTP_ISSUER } from "./mfa-messages";
import { TotpCodeField } from "./totp-code-field";

interface Pending {
  factorId: string;
  qrCode: string;
  secret: string;
}

/** Removes setup attempts that were never verified (they would block the same name). */
async function clearUnverified() {
  const db = createClient();
  const { data } = await db.auth.mfa.listFactors();
  for (const f of data?.all ?? []) {
    if (f.status !== "verified" && f.factor_type === "totp")
      await db.auth.mfa.unenroll({ factorId: f.id });
  }
}

/**
 * Adds an authenticator app (TOTP, RFC 6238: Microsoft Authenticator, Google Authenticator
 * and compatible apps): QR code or setup key, then one code to prove the app works. The
 * secret exists only in this component's state while the user sets up the app.
 */
export function EnrollFlow({
  idPrefix,
  defaultName = "Authenticator app",
  askName = false,
  onEnrolled,
  onCancel,
}: {
  idPrefix: string;
  defaultName?: string;
  askName?: boolean;
  onEnrolled: () => void | Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(defaultName);
  const [pending, setPending] = useState<Pending | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [once, verifying] = useSingleFlight();

  const start = async () => {
    const friendlyName = name.trim();
    if (!friendlyName || friendlyName.length > 60) {
      setError("Name the authenticator (up to 60 characters), for example “Work phone”.");
      return;
    }
    setError(null);
    setStarting(true);
    try {
      await clearUnverified();
      const { data, error: e } = await createClient().auth.mfa.enroll({
        factorType: "totp",
        friendlyName,
        issuer: TOTP_ISSUER,
      });
      if (e || !data) {
        setError(mfaErrorMessage(e));
        return;
      }
      setPending({ factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
    } catch {
      setError(mfaErrorMessage(null));
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    const factorId = pending?.factorId;
    setPending(null);
    setCode("");
    if (factorId)
      await createClient()
        .auth.mfa.unenroll({ factorId })
        .catch(() => undefined);
    onCancel?.();
  };

  const verify = once(async () => {
    if (!pending) return;
    setError(null);
    if (!isCompleteTotpCode(code)) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    try {
      const { error: e } = await createClient().auth.mfa.challengeAndVerify({
        factorId: pending.factorId,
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
    setPending(null);
    await onEnrolled();
  });

  if (!pending)
    return (
      <div className="grid gap-4">
        {askName && (
          <FormField
            label="Name"
            htmlFor={`${idPrefix}-name`}
            hint="Helps you tell your authenticators apart, for example “Work phone”."
          >
            <Input
              id={`${idPrefix}-name`}
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              className="sm:w-72"
            />
          </FormField>
        )}
        <FormError message={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void start()} disabled={starting}>
            {starting && <Loader2 aria-hidden className="animate-spin" />}
            {starting ? "Preparing…" : "Set up authenticator app"}
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    );

  const key = formatSetupKey(pending.secret);
  return (
    <form
      className="grid gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void verify();
      }}
    >
      <ol className="grid list-decimal gap-4 pl-5 text-sm">
        <li className="grid gap-1">
          <span>
            Open Microsoft Authenticator, Google Authenticator or another authenticator app and add
            an account.
          </span>
          <span className="text-muted-foreground" data-testid="mfa-stale-entry-hint">
            Each setup has its own code. If the app already shows a CloudLedger entry from a setup
            you did not finish, delete it: only the entry you add now will work.
          </span>
        </li>
        <li className="grid gap-3">
          <span>Scan this QR code with the app.</span>
          <span className="inline-flex w-fit rounded-lg border bg-white p-3">
            {/* SVG data URL generated by Supabase Auth for this enrollment only. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={pending.qrCode}
              alt="QR code for adding CloudLedger to your authenticator app"
              width={176}
              height={176}
              data-testid="mfa-qr"
            />
          </span>
          <span className="grid gap-1.5">
            <span className="text-muted-foreground">
              Can’t scan it? Choose “enter a setup key” in the app, use time-based codes, and type
              this key:
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <code
                className="rounded-md bg-muted px-2.5 py-1.5 font-mono text-sm tracking-wider break-all"
                data-testid="mfa-setup-key"
              >
                {key}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(pending.secret)
                    .then(() => toast.success("Setup key copied"))
                    .catch(() => toast.error("Copy the key manually"))
                }
              >
                <Copy aria-hidden />
                Copy key
              </Button>
            </span>
          </span>
        </li>
        <li className="grid gap-3">
          <span>Enter the 6-digit code the app shows for CloudLedger.</span>
          <TotpCodeField
            id={`${idPrefix}-code`}
            value={code}
            onChange={setCode}
            error={error}
            hint="Codes change every 30 seconds."
          />
        </li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <SubmitButton pending={verifying} idle="Verify and turn on" busy="Verifying…" />
        <Button type="button" variant="ghost" onClick={() => void cancel()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
