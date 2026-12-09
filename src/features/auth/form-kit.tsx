"use client";

import { CheckCircle2, Loader2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** Shared pieces of the authentication and account forms. */

export const OFFLINE = "CloudLedger could not be reached. Check your connection and try again.";
export const TOO_MANY = "Too many attempts. Wait a minute and try again.";

export function FormError({ message }: { message: ReactNode }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

export function FormNotice({ message }: { message: ReactNode }) {
  if (!message) return null;
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-md bg-success-soft px-3 py-2 text-sm text-success"
    >
      <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />
      {message}
    </p>
  );
}

export function SubmitButton({
  pending,
  idle,
  busy,
  disabled = false,
}: {
  pending: boolean;
  idle: string;
  busy: string;
  /** Not yet possible (for example, the security check is still running). */
  disabled?: boolean;
}) {
  return (
    <Button type="submit" disabled={pending || disabled} aria-busy={pending || undefined}>
      {pending && <Loader2 aria-hidden className="animate-spin" />}
      {pending ? busy : idle}
    </Button>
  );
}

/**
 * Runs a submit handler at most once at a time (Enter + click, double clicks) and reports
 * whether it is running. (`formState.isSubmitting` alone is not enough: a second, ignored
 * submission would reset it while the first is still in flight.)
 */
export function useSingleFlight() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const once =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      if (busy.current) return;
      busy.current = true;
      setPending(true);
      try {
        await fn(...args);
      } finally {
        busy.current = false;
        setPending(false);
      }
    };
  return [once, pending] as const;
}
