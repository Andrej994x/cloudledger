"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { settleStepUp, subscribeStepUp, type StepUpRequest } from "@/lib/mfa/step-up";
import { VerifyTotpForm } from "./verify-form";

/**
 * Global prompt for step-up authentication (see `requestStepUp`): a sensitive operation was
 * refused because the last authenticator code is older than 10 minutes. Verifying a code
 * refreshes the session (new `totp` timestamp) and the operation runs again.
 */
export function StepUpDialog() {
  const [request, setRequest] = useState<StepUpRequest | null>(null);
  useEffect(() => subscribeStepUp(setRequest), []);
  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && settleStepUp(false)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Confirm it’s you</DialogTitle>
          <DialogDescription>
            This change is protected. Enter a code from your authenticator app to continue.
          </DialogDescription>
        </DialogHeader>
        {request && (
          <VerifyTotpForm
            key={request.id}
            idPrefix="step-up"
            submitLabel="Confirm"
            onVerified={() => settleStepUp(true)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
