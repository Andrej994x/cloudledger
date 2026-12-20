import {
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  CircleHelp,
  Clock,
  Info,
  Loader2,
  MinusCircle,
  ShieldAlert,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type {
  ConnectionStatus,
  FindingStatus,
  HealthState,
  Priority,
  RecommendationStatus,
  Severity,
  SyncStatus,
} from "@/lib/domain/types";
import { cn } from "@/lib/utils";

/**
 * Status vocabulary. Every status is shown as icon + text, never by color alone.
 */

type Variant = "success" | "warning" | "danger" | "info" | "muted" | "outline" | "default";

function StatusBadge({
  icon: Icon,
  label,
  variant,
  className,
  spin,
}: {
  icon: LucideIcon;
  label: string;
  variant: Variant;
  className?: string;
  spin?: boolean;
}) {
  return (
    <Badge variant={variant} className={className}>
      <Icon aria-hidden className={cn(spin && "animate-spin")} />
      {label}
    </Badge>
  );
}

export const SEVERITY_META: Record<Severity, { label: string; icon: LucideIcon; color: string }> = {
  critical: { label: "Critical", icon: AlertOctagon, color: "var(--sev-critical)" },
  high: { label: "High", icon: ShieldAlert, color: "var(--sev-high)" },
  medium: { label: "Medium", icon: AlertTriangle, color: "var(--sev-medium)" },
  low: { label: "Low", icon: Info, color: "var(--sev-low)" },
  informational: { label: "Info", icon: CircleDot, color: "var(--sev-info)" },
};

/** The provider's severity; null renders "Not provided" (never a default, OD-C03-02). */
export function SeverityBadge({
  severity,
  className,
}: {
  severity: Severity | null;
  className?: string;
}) {
  if (severity === null)
    return (
      <span
        className={cn(
          "inline-flex w-fit items-center rounded-md border px-1.5 py-0.5 text-xs whitespace-nowrap text-muted-foreground",
          className,
        )}
      >
        Not provided
      </span>
    );
  const m = SEVERITY_META[severity];
  const Icon = m.icon;
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap",
        className,
      )}
      style={{
        color: m.color,
        borderColor: `color-mix(in oklab, ${m.color} 35%, transparent)`,
        background: `color-mix(in oklab, ${m.color} 9%, transparent)`,
      }}
    >
      <Icon aria-hidden className="size-3" />
      {m.label}
    </span>
  );
}

const FINDING_STATUS: Record<FindingStatus, [string, LucideIcon, Variant]> = {
  open: ["Open", CircleDot, "danger"],
  acknowledged: ["Acknowledged", Clock, "warning"],
  in_progress: ["In progress", Loader2, "info"],
  resolved: ["Resolved", CheckCircle2, "success"],
  accepted_risk: ["Accepted risk", MinusCircle, "muted"],
  false_positive: ["False positive", XCircle, "muted"],
};

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
  const [label, icon, variant] = FINDING_STATUS[status];
  return <StatusBadge icon={icon} label={label} variant={variant} />;
}

export const FINDING_STATUS_LABELS = Object.fromEntries(
  Object.entries(FINDING_STATUS).map(([k, v]) => [k, v[0]]),
) as Record<FindingStatus, string>;

const REC_STATUS: Record<RecommendationStatus, [string, LucideIcon, Variant]> = {
  open: ["Open", CircleDot, "info"],
  acknowledged: ["Acknowledged", Clock, "warning"],
  in_progress: ["In progress", Loader2, "info"],
  completed: ["Completed", CheckCircle2, "success"],
  dismissed: ["Dismissed", XCircle, "muted"],
  accepted_risk: ["Accepted risk", MinusCircle, "muted"],
};

export function RecommendationStatusBadge({ status }: { status: RecommendationStatus }) {
  const [label, icon, variant] = REC_STATUS[status];
  return <StatusBadge icon={icon} label={label} variant={variant} />;
}

export const RECOMMENDATION_STATUS_LABELS = Object.fromEntries(
  Object.entries(REC_STATUS).map(([k, v]) => [k, v[0]]),
) as Record<RecommendationStatus, string>;

const HEALTH: Record<HealthState, [string, LucideIcon, Variant]> = {
  healthy: ["Available", CheckCircle2, "success"],
  warning: ["Degraded", AlertTriangle, "warning"],
  unhealthy: ["Unavailable", AlertOctagon, "danger"],
  unknown: ["Unknown", CircleHelp, "muted"],
};

export function HealthBadge({
  state,
  noData = false,
  className,
}: {
  state: HealthState;
  /** Azure Resource Health returned no status for this resource (not Microsoft's "Unknown"). */
  noData?: boolean;
  className?: string;
}) {
  const [label, icon, variant] = noData
    ? (["No data", CircleHelp, "muted"] as const)
    : HEALTH[state];
  return <StatusBadge icon={icon} label={label} variant={variant} className={className} />;
}

const PRIORITY: Record<Priority, [string, LucideIcon, Variant]> = {
  critical: ["Critical", AlertOctagon, "danger"],
  high: ["High", ArrowUp, "danger"],
  medium: ["Medium", AlertTriangle, "warning"],
  low: ["Low", ArrowDown, "muted"],
};

/** Azure Advisor impact; "Not provided" when Microsoft returned none. */
export function PriorityBadge({ priority }: { priority: Priority | null }) {
  if (priority === null)
    return (
      <span className="inline-flex w-fit items-center rounded-md border px-1.5 py-0.5 text-xs whitespace-nowrap text-muted-foreground">
        Not provided
      </span>
    );
  const [label, icon, variant] = PRIORITY[priority];
  return <StatusBadge icon={icon} label={label} variant={variant} />;
}

const CONNECTION: Record<ConnectionStatus, [string, LucideIcon, Variant]> = {
  pending: ["Pending", CircleDashed, "muted"],
  active: ["Connected", CheckCircle2, "success"],
  degraded: ["Degraded", AlertTriangle, "warning"],
  error: ["Error", XCircle, "danger"],
  disabled: ["Disabled", MinusCircle, "muted"],
};

export function ConnectionStatusBadge({ status }: { status: ConnectionStatus }) {
  const [label, icon, variant] = CONNECTION[status];
  return <StatusBadge icon={icon} label={label} variant={variant} />;
}

const SYNC: Record<SyncStatus, [string, LucideIcon, Variant, boolean?]> = {
  queued: ["Queued", Clock, "muted"],
  running: ["Running", Loader2, "info", true],
  succeeded: ["Succeeded", CheckCircle2, "success"],
  partial: ["Partial", AlertTriangle, "warning"],
  failed: ["Failed", XCircle, "danger"],
  cancelled: ["Cancelled", MinusCircle, "muted"],
};

export function SyncStatusBadge({ status }: { status: SyncStatus }) {
  const [label, icon, variant, spin] = SYNC[status];
  return <StatusBadge icon={icon} label={label} variant={variant} spin={spin} />;
}
