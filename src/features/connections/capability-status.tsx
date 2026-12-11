import {
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  KeyRound,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import {
  CAPABILITIES,
  type Capability,
  type CapabilityState,
  type CapabilityStatus,
  type SyncKind,
} from "@/lib/domain/types";

export const CAPABILITY_LABELS: Record<Capability, string> = {
  inventory: "Inventory (Resource Graph)",
  costs: "Costs (Cost Management)",
  metrics: "Metrics (Azure Monitor)",
  advisor: "Recommendations (Advisor)",
  security: "Security configuration rules (CloudLedger)",
  defender: "Microsoft Defender for Cloud",
  activity: "Activity Log",
  resource_health: "Resource Health",
  service_health: "Service Health",
};

/**
 * The narrower job kind an automatic follow-up uses to read a capability again (CB-12); the
 * same mapping as `private.capability_sync_kind` in the database. Advisor has none: it is read
 * again by the next full synchronization.
 */
export const FOLLOW_UP_KIND: Record<Capability, SyncKind | null> = {
  inventory: "inventory",
  resource_health: "inventory",
  service_health: "inventory",
  security: "security",
  defender: "security",
  costs: "costs",
  metrics: "metrics",
  activity: "activity",
  advisor: null,
};

/** Short names of synchronization job kinds. */
export const SYNC_KIND_LABEL: Record<SyncKind, string> = {
  full: "full sync",
  inventory: "inventory sync",
  costs: "cost sync",
  security: "security sync",
  metrics: "metrics sync",
  activity: "Activity Log sync",
  validate: "connection check",
};

/** What a capability's run count counts (CB-15: Activity Log rows are events, not operations). */
export const CAPABILITY_COUNT_UNIT: Record<Capability, string> = {
  inventory: "resources",
  costs: "cost rows",
  metrics: "metric points stored",
  advisor: "recommendations",
  security: "rule evaluations",
  defender: "unhealthy assessments",
  activity: "Activity Log events (individual events, not grouped operations)",
  resource_health: "health signals",
  service_health: "Service Health events",
};

export const CAPABILITY_STATE: Record<CapabilityState, [string, LucideIcon, string]> = {
  available: ["Available", CheckCircle2, "text-success"],
  partial: ["Incomplete", CircleDashed, "text-warning"],
  missing_permission: ["Missing permission", KeyRound, "text-warning"],
  unsupported: ["Not available for this tenant", Ban, "text-muted-foreground"],
  error: ["Error", XCircle, "text-danger"],
  unknown: ["Not checked yet", CircleHelp, "text-muted-foreground"],
};

/** Note shown for a capability recorded by the connect-time check (G-02). */
export const CONNECTION_CHECK_NOTE =
  "Checked with one read-only request when the connection was made; the first synchronization replaces this result.";

/** Connect-time capability results, shown before the wizard completes (G-02, R11.3). */
export function CapabilityCheckList({
  capabilities,
}: {
  capabilities: Partial<Record<Capability, CapabilityStatus>>;
}) {
  return (
    <ul className="grid gap-2" aria-label="Capability check">
      {CAPABILITIES.map((k) => {
        const cap = capabilities[k];
        const [label, Icon, color] = CAPABILITY_STATE[cap?.status ?? "unknown"];
        return (
          <li key={k} className="flex items-start gap-2" data-testid={`capability-${k}`}>
            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${color}`} />
            <div className="min-w-0">
              <p>
                {CAPABILITY_LABELS[k]} <span className="text-muted-foreground">· {label}</span>
              </p>
              {cap?.message && <p className="text-xs text-muted-foreground">{cap.message}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
