import type { BudgetStatus } from "./budgets";
import { connectionFreshness, formatAge, listCapabilities } from "./freshness";
import type {
  Budget,
  Connection,
  Finding,
  HealthEvent,
  MonitorAlert,
  Recommendation,
  Resource,
  Severity,
  ConnectionSyncState,
} from "./types";

/**
 * The Action Center lists what needs the customer's attention across clients (OD-C03-10): current
 * Microsoft records (Defender for Cloud, Azure Advisor) still open in the customer's workflow,
 * Resource Health issues, budget thresholds crossed, failed or stale synchronization and expiring
 * credentials. Items are facts with their source; CloudLedger adds no score, ranking or advice.
 * The list is ordered by date, newest first.
 */
export type ActionKind =
  | "finding"
  | "recommendation"
  | "alert"
  | "budget"
  | "sync"
  | "connection"
  | "health"
  | "credential";

export interface ActionItem {
  id: string;
  kind: ActionKind;
  /** Microsoft's severity (Defender) or impact (Advisor); null for facts and when not provided. */
  severity: "critical" | "high" | "medium" | "low" | "info" | null;
  title: string;
  /** What the source reports, attributed; never a CloudLedger conclusion. */
  why: string;
  clientId: string | null;
  resourceId: string | null;
  href: string;
  detectedAt: string;
}

function sev(s: Severity | null): ActionItem["severity"] {
  return s === "informational" ? "info" : s;
}

/**
 * Azure Monitor severities by Microsoft's own names (Sev0 Critical, Sev1 Error, Sev2 Warning,
 * Sev3 Informational, Sev4 Verbose), for the Action Center's severity filter. An unknown value
 * stays without a severity.
 */
export function alertSeverity(s: string | null): ActionItem["severity"] {
  switch (s) {
    case "Sev0":
      return "critical";
    case "Sev1":
      return "high";
    case "Sev2":
      return "medium";
    case "Sev3":
    case "Sev4":
      return "info";
    default:
      return null;
  }
}

const ACTIVE = ["open", "acknowledged", "in_progress"];

export interface ActionInputs {
  now: Date;
  findings: readonly Finding[];
  recommendations: readonly Recommendation[];
  budgets: readonly { budget: Budget; status: BudgetStatus }[];
  connections: readonly Connection[];
  /** Per-connection synchronization state (exact per connection, CX-C1-R2-03). */
  syncStates: readonly ConnectionSyncState[];
  healthEvents: readonly HealthEvent[];
  /** Azure Monitor alerts, with the inventory id of their target when known. */
  alerts?: readonly (MonitorAlert & { resourceId: string | null })[];
  resources: ReadonlyMap<string, Pick<Resource, "name" | "clientId">>;
  staleAfterHours: number;
}

export function buildActionItems(input: ActionInputs): ActionItem[] {
  const now = input.now.getTime();
  const items: ActionItem[] = [];
  const resName = (id: string | null) =>
    id ? (input.resources.get(id)?.name ?? "resource") : null;

  for (const f of input.findings) {
    if (!f.isCurrent || !ACTIVE.includes(f.status)) continue;
    items.push({
      id: `finding:${f.id}`,
      kind: "finding",
      severity: sev(f.severity),
      title: f.title,
      why: f.description ?? "Microsoft Defender for Cloud reports this assessment as unhealthy.",
      clientId: f.clientId,
      resourceId: f.resourceId,
      href: `/security?finding=${f.id}`,
      detectedAt: f.firstDetectedAt,
    });
  }

  for (const r of input.recommendations) {
    if (!r.isCurrent || !ACTIVE.includes(r.status)) continue;
    items.push({
      id: `recommendation:${r.id}`,
      kind: "recommendation",
      // Advisor's impact, as provided; null when Microsoft provided none.
      severity: r.impact,
      title: r.title,
      why: "Azure Advisor recommendation.",
      clientId: r.clientId,
      resourceId: r.resourceId,
      href: `/recommendations?recommendation=${r.id}`,
      detectedAt: r.firstDetectedAt,
    });
  }

  // Azure Monitor alerts still returned by Microsoft and open in the customer's workflow. The
  // monitor condition is Microsoft's and shown as such; a resolved condition does not close the
  // customer's item, and an alert no longer returned is not listed (kept on the Monitoring page).
  for (const a of input.alerts ?? []) {
    if (a.notReturnedSince || !ACTIVE.includes(a.status)) continue;
    items.push({
      id: `alert:${a.id}`,
      kind: "alert",
      severity: alertSeverity(a.severity),
      // The target is shown beside the title (resourceId) or named here when not in inventory.
      title: `${a.severity ? `${a.severity}: ` : ""}${a.name ?? "Azure Monitor alert"}${
        !a.resourceId && a.targetResourceName ? ` (target ${a.targetResourceName})` : ""
      }`,
      why: `Azure Monitor: monitor condition ${a.monitorCondition ?? "not reported"}, alert state ${
        a.alertState ?? "not reported"
      }.`,
      clientId: a.clientId,
      resourceId: a.resourceId,
      href: `/monitoring?tab=alerts&alert=${a.id}`,
      detectedAt: a.startedAt ?? a.firstObservedAt,
    });
  }

  for (const { budget, status } of input.budgets) {
    if (!budget.active) continue;
    if (status.state !== "exceeded" && status.state !== "warning") continue;
    const pct = Math.round((status.utilization ?? 0) * 100);
    items.push({
      id: `budget:${budget.id}`,
      kind: "budget",
      severity: null,
      title:
        status.state === "exceeded"
          ? `Budget "${budget.name}" exceeded (${pct}%)`
          : `Budget "${budget.name}" at ${pct}%`,
      why: `Recorded spending is ${pct}% of your ${budget.period} budget.`,
      clientId: budget.clientId,
      resourceId: null,
      href: `/costs?tab=budgets&budget=${budget.id}`,
      detectedAt: input.now.toISOString(),
    });
  }

  const lastFinished = new Map(input.syncStates.map((s) => [s.connectionId, s.lastFinished]));
  for (const c of input.connections) {
    // C1-13: stale data, from each capability's last complete result and the current time,
    // whether or not any synchronization runs. A disabled connection is the user's choice.
    const fresh =
      c.status === "disabled" ? null : connectionFreshness(c, input.now, input.staleAfterHours);
    if (fresh?.state === "stale") {
      const oldest = fresh.stale[0]!;
      const becameStale = new Date(
        Date.parse(oldest.lastCompleteAt!) + input.staleAfterHours * 3_600_000,
      ).toISOString();
      items.push({
        id: `freshness:${c.id}`,
        kind: "connection",
        severity: null,
        title: `Data from ${c.displayName} is stale`,
        why: `The last complete ${listCapabilities(fresh.stale.map((f) => f.capability))} data is older than the ${input.staleAfterHours}-hour threshold (oldest: ${formatAge(oldest.ageHours!)}). Stored data is still shown as of its last complete read.`,
        clientId: c.clientId,
        resourceId: null,
        href: `/connections?connection=${c.id}`,
        detectedAt: becameStale,
      });
    }
    const job = lastFinished.get(c.id);
    if (job && (job.status === "failed" || job.status === "partial")) {
      items.push({
        id: `sync:${job.id}`,
        kind: "sync",
        severity: null,
        title: `${job.status === "failed" ? "Synchronization failed" : "Partial synchronization"} for ${c.displayName}`,
        why:
          job.errorSummary ??
          "One or more capabilities could not be synchronized; their data is shown as of the last complete read.",
        clientId: c.clientId,
        resourceId: null,
        href: `/connections?connection=${c.id}`,
        detectedAt: job.finishedAt,
      });
    }
    if (c.credentialExpiresAt) {
      const days = (new Date(c.credentialExpiresAt).getTime() - now) / 86_400_000;
      if (days < 30) {
        items.push({
          id: `credential:${c.id}`,
          kind: "credential",
          severity: null,
          title:
            days < 0
              ? `Credentials for ${c.displayName} have expired`
              : `Credentials for ${c.displayName} expire in ${Math.ceil(days)} days`,
          why: "When the client secret expires, synchronization stops and data becomes stale.",
          clientId: c.clientId,
          resourceId: null,
          href: `/connections?connection=${c.id}`,
          detectedAt: input.now.toISOString(),
        });
      }
    }
  }

  for (const h of input.healthEvents) {
    if (h.resolvedAt || h.healthState === "available") continue;
    items.push({
      id: `health:${h.id}`,
      kind: "health",
      severity: null,
      title: h.resourceId ? `${resName(h.resourceId)}: ${h.title}` : h.title,
      why: h.summary ?? "Azure reports a health issue affecting this scope.",
      clientId: h.clientId,
      resourceId: h.resourceId,
      href: h.resourceId ? `/inventory/${h.resourceId}?tab=monitoring` : "/monitoring",
      detectedAt: h.startedAt,
    });
  }

  return items.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || a.id.localeCompare(b.id));
}
