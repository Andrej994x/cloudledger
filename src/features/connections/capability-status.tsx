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
  secure_score: "Secure Score (Defender for Cloud)",
  defender: "Microsoft Defender for Cloud",
  activity: "Activity Log",
  resource_health: "Resource Health",
  service_health: "Service Health",
  change_history: "Change history (Resource Graph)",
  locks: "Management locks",
  rbac: "Role assignments (Azure RBAC)",
  cost_forecast: "Cost forecast (Cost Management)",
  defender_plans: "Defender plans (Defender for Cloud)",
  policy: "Azure Policy compliance",
  monitor_alerts: "Azure Monitor alerts",
  backup_items: "Backup items (Azure Backup)",
  backup_jobs: "Backup jobs (Azure Backup)",
  patch_assessment: "Patch assessment (Update Manager)",
  impacted_resources: "Service Health impacted resources",
  maintenance: "Maintenance updates (Maintenance)",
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
  changes: "change history sync",
  governance: "governance sync",
  monitoring: "monitoring sync",
  identity: "Microsoft Entra ID sync",
};

/** What a capability's run count counts (CB-15: Activity Log rows are events, not operations). */
export const CAPABILITY_COUNT_UNIT: Record<Capability, string> = {
  inventory: "resources",
  costs: "cost rows",
  metrics: "metric points stored",
  advisor: "recommendations",
  secure_score: "Secure Score items",
  defender: "unhealthy assessments",
  activity: "Activity Log events (individual events, not grouped operations)",
  resource_health: "health signals",
  service_health: "Service Health events",
  change_history: "Microsoft change records",
  locks: "locks",
  rbac: "role assignments and referenced role definitions",
  cost_forecast: "forecast rows",
  defender_plans: "Defender plan settings",
  policy: "policy assignment summaries and non-compliant, error or conflicting state records",
  monitor_alerts: "fired alerts",
  backup_items: "backup items",
  backup_jobs: "backup jobs",
  patch_assessment: "patch assessment results",
  impacted_resources: "impacted resource records",
  maintenance: "maintenance update records",
};

export const CAPABILITY_STATE: Record<CapabilityState, [string, LucideIcon, string]> = {
  available: ["Available", CheckCircle2, "text-success"],
  partial: ["Incomplete", CircleDashed, "text-warning"],
  missing_permission: ["Missing permission", KeyRound, "text-warning"],
  unsupported: ["Not available", Ban, "text-muted-foreground"],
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
