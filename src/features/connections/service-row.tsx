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
import { Progress } from "@/components/ui/progress";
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
export function ServiceStatusBadge({ status }: { status: ServiceStatus }) {
  const [Icon, variant] = LOOK[status.state];
  return (
    <Badge variant={variant} data-testid="service-status" data-state={status.state}>
      <Icon aria-hidden className={cn(Icon === Loader2 && "motion-safe:animate-spin")} />
      {status.label}
    </Badge>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
  title?: string;
}

/**
 * By the room of the card, not of the window: one column; then the state and the numbers between
 * the name and the actions; then everything side by side, with the same columns in every row.
 */
const GRID =
  "grid min-w-0 gap-x-6 gap-y-3 px-4 py-3.5 text-sm @3xl:grid-cols-[13rem_minmax(0,1fr)_auto] @3xl:items-start @min-[70rem]:grid-cols-[14rem_16rem_minmax(0,1fr)_auto]";

/**
 * One Microsoft service of one tenant in a single row: what it is, its state, the numbers that
 * matter and what can be done. Everything else is in the details.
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
  progress,
  facts = [],
  notice,
  actions,
  sync,
  children,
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
  /** Of the running synchronization. */
  progress?: number;
  facts?: readonly Fact[];
  notice?: ReactNode;
  /** Before "Sync now" and "Details". */
  actions?: ReactNode;
  sync?: {
    /** Why it cannot be used now; shown, because a switched-off button does not say it. */
    blocked: string | null;
    running: boolean;
    onSync: () => void;
  };
  children?: ReactNode;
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
        <div className="grid min-w-0 justify-items-start gap-1">
          {status}
          {progress !== undefined && (
            <Progress value={progress} aria-label="Sync progress" className="mt-1 h-1.5 max-w-56" />
          )}
        </div>
        <div className="min-w-0 @3xl:col-start-2 @3xl:row-start-2 @min-[70rem]:col-start-auto @min-[70rem]:row-start-auto">
          {facts.length > 0 && (
            <dl className="flex flex-wrap gap-x-5 gap-y-2">
              {facts.map((f) => (
                <div key={f.label} className="min-w-0" title={f.title}>
                  <dt className="text-xs text-muted-foreground">{f.label}</dt>
                  <dd className="font-medium tabular-nums">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {notice && <div className={cn(facts.length > 0 && "mt-2")}>{notice}</div>}
        </div>
        <div className="grid gap-1 @3xl:col-start-3 @3xl:row-span-2 @3xl:row-start-1 @3xl:justify-items-end @min-[70rem]:col-start-auto @min-[70rem]:row-auto">
          <div className="flex flex-wrap gap-2 @3xl:justify-end">
            {actions}
            {sync && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!sync.blocked}
                aria-label={`Sync now: ${name}`}
                aria-describedby={sync.blocked ? id : undefined}
                onClick={sync.onSync}
              >
                <RefreshCw aria-hidden className={cn(sync.running && "motion-safe:animate-spin")} />{" "}
                Sync now
              </Button>
            )}
            {onOpen && (
              <Button size="sm" variant="ghost" aria-label={`Details: ${name}`} onClick={onOpen}>
                Details
              </Button>
            )}
          </div>
          {sync?.blocked && (
            <p id={id} className="max-w-56 text-xs text-muted-foreground @3xl:text-right">
              {sync.blocked}
            </p>
          )}
        </div>
        {children && <div className="col-span-full min-w-0">{children}</div>}
      </div>
    </section>
  );
}

export function StatusText({ status }: { status: ServiceStatus }) {
  return (
    <>
      <ServiceStatusBadge status={status} />
      {status.detail && (
        <p className="text-xs wrap-anywhere text-muted-foreground" data-testid="status-detail">
          {status.detail}
        </p>
      )}
    </>
  );
}

/** A short amber or red line about something that needs somebody. */
export function Notice({
  tone = "warning",
  children,
  ...props
}: { tone?: "warning" | "danger"; children: ReactNode } & ComponentProps<"p">) {
  return (
    <p
      className={cn(
        "flex items-start gap-1.5 text-xs",
        tone === "warning" ? "text-warning" : "text-danger",
      )}
      {...props}
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}
