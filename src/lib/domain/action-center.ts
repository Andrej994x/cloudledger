import type { BudgetStatus } from "./budgets";
import { connectionFreshness, formatAge, listCapabilities } from "./freshness";
import type {
  Budget,
  Connection,
  Finding,
  HealthEvent,
  Recommendation,
  Resource,
  Severity,
  ConnectionSyncState,
} from "./types";

/**
 * The Action Center answers "what should I look at first across all clients?".
 *
 * Every candidate gets a transparent score:
 *   score = impact × urgency
 * impact  — severity/priority weight (critical 100, high 60, medium 30, low 10, info 3)
 * urgency — 1.0 for new items (≤ 3 days), 0.8 within 14 days, 0.6 older; ×1.25 for
 *           conditions that are actively getting worse (exceeded budget, failing sync).
 * Savings-bearing recommendations add min(20, savings / 25) to impact.
 */
export type ActionKind =
  "finding" | "recommendation" | "budget" | "sync" | "connection" | "health" | "credential";

export interface ActionItem {
  id: string;
  kind: ActionKind;
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  why: string;
  nextStep: string;
  clientId: string | null;
  resourceId: string | null;
  href: string;
  detectedAt: string;
  score: number;
}

const WEIGHT = { critical: 100, high: 60, medium: 30, low: 10, info: 3, informational: 3 } as const;

function urgency(detectedAt: string, now: number): number {
  const days = (now - new Date(detectedAt).getTime()) / 86_400_000;
  return days <= 3 ? 1 : days <= 14 ? 0.8 : 0.6;
}

function sev(s: Severity): ActionItem["severity"] {
  return s === "informational" ? "info" : s;
}

export interface ActionInputs {
  now: Date;
  findings: readonly Finding[];
  recommendations: readonly Recommendation[];
  budgets: readonly { budget: Budget; status: BudgetStatus }[];
  connections: readonly Connection[];
  /** Per-connection synchronization state (exact per connection, CX-C1-R2-03). */
  syncStates: readonly ConnectionSyncState[];
  healthEvents: readonly HealthEvent[];
  resources: ReadonlyMap<string, Pick<Resource, "name" | "clientId">>;
  staleAfterHours: number;
}

export function buildActionItems(input: ActionInputs): ActionItem[] {
  const now = input.now.getTime();
  const items: ActionItem[] = [];
  const resName = (id: string | null) =>
    id ? (input.resources.get(id)?.name ?? "resource") : null;

  for (const f of input.findings) {
    if (!["open", "in_progress", "acknowledged"].includes(f.status)) continue;
    if (!["critical", "high", "medium"].includes(f.severity)) continue;
    items.push({
      id: `finding:${f.id}`,
      kind: "finding",
      severity: sev(f.severity),
      title: f.title,
      why: f.risk ?? f.description,
      nextStep: f.remediation ?? "Review the finding and its evidence.",
      clientId: f.clientId,
      resourceId: f.resourceId,
      href: `/security?finding=${f.id}`,
      detectedAt: f.firstDetectedAt,
      score: Math.round(
        WEIGHT[f.severity] * urgency(f.firstDetectedAt, now) * (f.status === "open" ? 1 : 0.7),
      ),
    });
  }

  for (const r of input.recommendations) {
    if (!["open", "acknowledged", "in_progress"].includes(r.status)) continue;
    // C1-13: connection freshness is evaluated below at read time; the recommendation is only
    // as current as the last synchronization that wrote it.
    if (r.ruleId === "operational.stale_connection") continue;
    const savingsBoost = r.estimatedMonthlySavings
      ? Math.min(20, r.estimatedMonthlySavings / 25)
      : 0;
    const score = Math.round(
      (WEIGHT[r.priority] + savingsBoost) * urgency(r.firstDetectedAt, now) * 0.9,
    );
    if (score < 8) continue;
    items.push({
      id: `recommendation:${r.id}`,
      kind: r.ruleId === "operational.stale_connection" ? "connection" : "recommendation",
      severity: r.priority,
      title: r.title,
      why: r.explanation,
      nextStep: r.recommendedAction,
      clientId: r.clientId,
      resourceId: r.resourceId,
      href: `/recommendations?recommendation=${r.id}`,
      detectedAt: r.firstDetectedAt,
      score,
    });
  }

  for (const { budget, status } of input.budgets) {
    if (!budget.active) continue;
    if (
      status.state !== "exceeded" &&
      status.state !== "warning" &&
      status.state !== "forecast_over"
    )
      continue;
    const severity =
      status.state === "exceeded" ? "high" : status.state === "warning" ? "medium" : "low";
    const pct = Math.round((status.utilization ?? 0) * 100);
    items.push({
      id: `budget:${budget.id}`,
      kind: "budget",
      severity,
      title:
        status.state === "exceeded"
          ? `Budget "${budget.name}" exceeded (${pct}%)`
          : status.state === "warning"
            ? `Budget "${budget.name}" at ${pct}%`
            : `Budget "${budget.name}" forecast to exceed`,
      why: `Spending is ${pct}% of the ${budget.period} budget${status.forecastUtilization ? `; the estimated period-end total is ${Math.round(status.forecastUtilization * 100)}%` : ""}.`,
      nextStep: "Review top cost contributors and recent changes for this scope.",
      clientId: budget.clientId,
      resourceId: null,
      href: `/costs?tab=budgets&budget=${budget.id}`,
      detectedAt: input.now.toISOString(),
      score: Math.round(WEIGHT[severity] * (status.state === "exceeded" ? 1.25 : 1)),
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
        severity: "high",
        title: `Data from ${c.displayName} is stale`,
        why: `The last complete ${listCapabilities(fresh.stale.map((f) => f.capability))} data is older than the ${input.staleAfterHours}-hour threshold (oldest: ${formatAge(oldest.ageHours!)}). Stored data is still shown as of its last complete read.`,
        nextStep:
          "Open the connection, review the last synchronization and its errors, and synchronize once the cause is fixed.",
        clientId: c.clientId,
        resourceId: null,
        href: `/connections?connection=${c.id}`,
        detectedAt: becameStale,
        score: Math.round(WEIGHT.high * 1.25 * urgency(becameStale, now)),
      });
    }
    const job = lastFinished.get(c.id);
    if (job && (job.status === "failed" || job.status === "partial")) {
      items.push({
        id: `sync:${job.id}`,
        kind: "sync",
        severity: job.status === "failed" ? "high" : "medium",
        title: `${job.status === "failed" ? "Synchronization failed" : "Partial synchronization"} for ${c.displayName}`,
        why:
          job.errorSummary ??
          "One or more capabilities could not be synchronized; affected data may be outdated.",
        nextStep: "Open the connection diagnostics and retry after fixing the reported problem.",
        clientId: c.clientId,
        resourceId: null,
        href: `/connections?connection=${c.id}`,
        detectedAt: job.finishedAt,
        score: Math.round(
          WEIGHT[job.status === "failed" ? "high" : "medium"] * 1.25 * urgency(job.finishedAt, now),
        ),
      });
    }
    if (c.credentialExpiresAt) {
      const days = (new Date(c.credentialExpiresAt).getTime() - now) / 86_400_000;
      if (days < 30) {
        const severity = days < 7 ? "high" : "medium";
        items.push({
          id: `credential:${c.id}`,
          kind: "credential",
          severity,
          title:
            days < 0
              ? `Credentials for ${c.displayName} have expired`
              : `Credentials for ${c.displayName} expire in ${Math.ceil(days)} days`,
          why: "When the client secret expires, synchronization stops and data becomes stale.",
          nextStep:
            "Create a new client secret in Microsoft Entra ID and replace it in CloudLedger.",
          clientId: c.clientId,
          resourceId: null,
          href: `/connections?connection=${c.id}`,
          detectedAt: input.now.toISOString(),
          score: WEIGHT[severity],
        });
      }
    }
  }

  for (const h of input.healthEvents) {
    if (h.resolvedAt || h.healthState === "available") continue;
    const severity = h.healthState === "unavailable" ? "high" : "medium";
    items.push({
      id: `health:${h.id}`,
      kind: "health",
      severity,
      title: h.resourceId ? `${resName(h.resourceId)}: ${h.title}` : h.title,
      why: h.summary ?? "The provider reports a health issue affecting this scope.",
      nextStep: "Check the resource's health history and the provider's service health page.",
      clientId: h.clientId,
      resourceId: h.resourceId,
      href: h.resourceId ? `/inventory/${h.resourceId}?tab=monitoring` : "/monitoring",
      detectedAt: h.startedAt,
      score: Math.round(WEIGHT[severity] * 1.1 * urgency(h.startedAt, now)),
    });
  }

  return items.sort((a, b) => b.score - a.score || b.detectedAt.localeCompare(a.detectedAt));
}
