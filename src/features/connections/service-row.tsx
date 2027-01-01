"use client";

import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock,
  KeyRound,
  ListChecks,
  Loader2,
  Plug,
  RefreshCw,
  Unplug,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useId, type ComponentProps, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ServiceState, ServiceStatus } from "@/lib/domain/service-status";
import { cn } from "@/lib/utils";

/** Green only for synchronized data, amber for what somebody has to look at, red for errors. */
const LOOK: Record<ServiceState, [LucideIcon, ComponentProps<typeof Badge>["variant"]]> = {
  disconnected: [Unplug, "muted"],
  not_checked: [CircleHelp, "muted"],
  checking: [Loader2, "info"],
  connected: [Plug, "muted"],
  no_access: [KeyRound, "warning"],
  awaiting_selection: [ListChecks, "warning"],
  queued: [Clock, "muted"],
  syncing: [Loader2, "info"],
  synced: [CheckCircle2, "success"],
  partial: [CircleDashed, "warning"],
  stale: [Clock, "warning"],
  failed: [XCircle, "danger"],
};

/** The one main state of a service, as an icon and a word. */
export function ServiceStatusBadge({
  status,
  accessOnly = false,
  testId = "service-status",
}: {
  status: ServiceStatus;
  /** It answers for the access alone, so an accepted one is good news of its own. */
  accessOnly?: boolean;
  testId?: string;
}) {
  const [Icon, look] = LOOK[status.state];
  const variant = accessOnly && status.state === "connected" ? "success" : look;
  return (
    <Badge variant={variant} data-testid={testId} data-state={status.state}>
      <Icon aria-hidden className={cn(Icon === Loader2 && "motion-safe:animate-spin")} />
      {status.label}
    </Badge>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
}

/**
 * By the room of the card, not of the window: on a phone one part below the other; then the name
 * beside the actions; then everything side by side, with the same columns in every row, so that
 * Azure and Microsoft Graph line up.
 */
const GRID =
  "grid min-w-0 gap-x-6 gap-y-3 px-4 py-3 text-sm @2xl:grid-cols-[minmax(0,1fr)_auto] @4xl:grid-cols-[minmax(0,15rem)_9rem_minmax(0,1fr)_auto] @4xl:items-center";

/**
 * One Microsoft service of one tenant in a single row: what it is, whether it is connected, how
 * the last synchronization ended, what needs somebody, and what can be done. Everything else is
 * in the details.
 */
export function ServiceRow({
  testId,
  icon: Icon,
  title,
  of,
  name,
  onOpen,
  synthetic = false,
  status,
  facts = [],
  notice,
  actions,
  sync,
}: {
  testId?: string;
  icon: LucideIcon;
  title: string;
  /** The tenant, so that the rows of several tenants have different names. */
  of: string;
  /** The connection's name; it opens the details. */
  name?: string;
  onOpen?: () => void;
  synthetic?: boolean;
  status: ReactNode;
  facts?: readonly Fact[];
  notice?: ReactNode;
  /** Before "Sync now" and "Details". */
  actions?: ReactNode;
  sync?: {
    /** Why it cannot be used now. */
    blocked: string | null;
    /** A sync that runs or waits: the button says so itself. */
    active: "running" | "queued" | null;
    /** The reason is not said anywhere else in the row. */
    explain: boolean;
    onSync: () => void;
  };
}) {
  const id = useId();
  return (
    <section aria-label={`${title} of ${of}`} data-testid={testId} className="@container min-w-0">
      <div className={GRID}>
        <div className="flex min-w-0 items-start gap-2.5">
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <h4 className="font-medium">{title}</h4>
            {name && (
              <button
                type="button"
                onClick={onOpen}
                className="rounded-sm text-left text-xs wrap-anywhere text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {name}
              </button>
            )}
            {synthetic && (
              <Badge variant="muted" className="ml-1.5">
                Synthetic
              </Badge>
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2 @2xl:col-span-2 @2xl:row-start-2 @4xl:contents">
          <div className="min-w-0">{status}</div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-1.5 empty:hidden">
            {facts.length > 0 && (
              <dl className="flex min-w-0 flex-wrap gap-x-8 gap-y-1.5">
                {facts.map((f) => (
                  <div key={f.label} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {notice}
          </div>
        </div>
        <div className="grid min-w-0 gap-1 @2xl:col-start-2 @2xl:row-start-1 @2xl:justify-items-end @4xl:col-start-4">
          <div className="flex flex-wrap items-center gap-2 @2xl:justify-end">
            {actions}
            {sync && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!sync.blocked}
                aria-label={`Sync now: ${name}, ${title}`}
                aria-describedby={sync.blocked ? id : undefined}
                onClick={sync.onSync}
                className="min-w-26"
              >
                <RefreshCw
                  aria-hidden
                  className={cn(sync.active === "running" && "motion-safe:animate-spin")}
                />{" "}
                {sync.active === "running"
                  ? "Syncing…"
                  : sync.active === "queued"
                    ? "Queued"
                    : "Sync now"}
              </Button>
            )}
            {onOpen && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Details: ${name}, ${title}`}
                onClick={onOpen}
              >
                Details
              </Button>
            )}
          </div>
          {sync?.blocked && (
            <p
              id={id}
              className={
                sync.explain ? "max-w-64 text-xs text-muted-foreground @2xl:text-right" : "sr-only"
              }
            >
              {sync.blocked}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** A short amber or red line about something that needs somebody. */
export function Notice({
  tone = "warning",
  action,
  children,
  ...props
}: {
  tone?: "warning" | "danger";
  /** Where it can be looked at or solved. */
  action?: { label: string; onClick: () => void };
  children: ReactNode;
} & ComponentProps<"p">) {
  return (
    <p
      className={cn(
        "flex items-start gap-1.5 text-xs",
        tone === "warning" ? "text-warning" : "text-danger",
      )}
      {...props}
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {children}
        {action && (
          <>
            {" "}
            {/* As high as a finger needs, without a higher line, which would leave the icon behind. */}
            <button
              type="button"
              onClick={action.onClick}
              className="rounded-sm font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:-my-2 pointer-coarse:min-h-8"
            >
              {action.label}
            </button>
          </>
        )}
      </span>
    </p>
  );
}
