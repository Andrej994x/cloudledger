import { AlertCircle, CircleSlash, Inbox, RefreshCw, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center",
        className,
      )}
    >
      <Icon aria-hidden className="size-8 text-muted-foreground/70" />
      <p className="text-sm font-medium">{title}</p>
      {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/**
 * Shown when the provider did not supply data (missing permission, unsupported capability,
 * failed sync). Distinct from "zero": CloudLedger never presents missing data as 0.
 */
export function DataUnavailable({
  title = "Data unavailable",
  reason,
  details,
  className,
}: {
  title?: string;
  reason?: ReactNode;
  /** "View details": the technical side of the reason. */
  details?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md border border-dashed bg-surface-muted px-3 py-2.5 text-sm",
        className,
      )}
      role="note"
    >
      <CircleSlash aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {reason && <p className="wrap-anywhere text-muted-foreground">{reason}</p>}
        {details && <div className="mt-1">{details}</div>}
      </div>
    </div>
  );
}

/**
 * C71-B1: only text CloudLedger wrote is shown. A message of the database or the network is
 * replaced, and its short code stays for whoever investigates.
 */
export function errorText(error: unknown): { message: string; code: string | null } {
  if (!(error instanceof Error)) return { message: "Something went wrong.", code: null };
  if (!("unexplained" in error && error.unexplained === true))
    return { message: error.message, code: null };
  const code = "code" in error && typeof error.code === "string" ? error.code.trim() : "";
  return {
    message:
      "CloudLedger could not read its stored data. This says nothing about your cloud resources.",
    code: /^[A-Z0-9]{3,10}$/.test(code) ? code : null,
  };
}

export function ErrorState({
  error,
  onRetry,
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  const { message, code } = errorText(error);
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-6 py-8 text-center",
        className,
      )}
    >
      <AlertCircle aria-hidden className="size-6 text-danger" />
      <p className="text-sm font-medium">Could not load this data</p>
      <p className="max-w-md text-sm text-muted-foreground">{message}</p>
      {code && <p className="text-xs text-muted-foreground">Error code {code}</p>}
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry} className="mt-1">
          <RefreshCw /> Try again
        </Button>
      )}
    </div>
  );
}

export function LoadingBlock({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" className={cn("space-y-2", className)} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  );
}
