"use client";

import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/**
 * Shared fallback for route error boundaries. Production errors from the server arrive
 * without their message (Next.js replaces it with a digest), so nothing internal is shown.
 */
export function ErrorView({
  error,
  retry,
  homeHref,
}: {
  error: unknown;
  retry: () => void;
  homeHref: string;
}) {
  const digest =
    typeof error === "object" && error && "digest" in error ? String(error.digest) : null;
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div
      role="alert"
      className="mx-auto grid max-w-md justify-items-center gap-3 py-16 text-center"
    >
      <AlertTriangle aria-hidden className="size-10 text-warning" />
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">
        This page could not be loaded. Your data is unaffected — CloudLedger never changes your
        cloud resources.
      </p>
      {digest && <p className="font-mono text-xs text-muted-foreground">Reference: {digest}</p>}
      <div className="mt-2 flex gap-2">
        <Button onClick={() => retry()}>Try again</Button>
        <Button asChild variant="outline">
          <Link href={homeHref}>Go to dashboard</Link>
        </Button>
      </div>
    </div>
  );
}
