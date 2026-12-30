import { ADVISOR_STATUS_LABEL, type AdvisorProviderStatus } from "./advisor";
import { recordView } from "./provider-state";
import type {
  AlertWorkflowStatus,
  Finding,
  FindingStatus,
  MonitorAlert,
  Recommendation,
  RecommendationStatus,
} from "./types";

/**
 * O-2: what Microsoft reports and where your team stands are two facts, named side by side and
 * never combined. A condition Microsoft reports as resolved does not close the team's item, and
 * closing the item changes nothing in Azure.
 */
export interface MicrosoftState {
  state: "active" | "resolved" | "not_reported";
  label: string;
  /** When CloudLedger last read this state from Microsoft; null when not recorded. */
  readAt: string | null;
}

/** Azure Monitor's monitor condition: Fired (still met) or Resolved. Others are not guessed. */
export function alertMicrosoftState(
  a: Pick<MonitorAlert, "monitorCondition" | "observedAt" | "notReturnedSince">,
): MicrosoftState {
  const readAt = a.observedAt || null;
  // No longer returned: the stored condition is the last one seen, not the present one.
  if (a.notReturnedSince)
    return { state: "not_reported", label: "No longer returned by Azure", readAt };
  switch (a.monitorCondition) {
    case "Fired":
      return { state: "active", label: "Active in Azure", readAt };
    case "Resolved":
      return { state: "resolved", label: "Resolved in Azure", readAt };
    case null:
      return { state: "not_reported", label: "Azure condition not reported", readAt };
    default:
      return { state: "not_reported", label: `Azure condition: ${a.monitorCondition}`, readAt };
  }
}

/** Advisor's own state of a recommendation, as last read. */
export function advisorMicrosoftState(
  x: Pick<Recommendation, "providerStatus" | "isCurrent" | "retiredAt" | "lastEvaluatedAt">,
): MicrosoftState | null {
  const readAt = x.lastEvaluatedAt || null;
  switch (recordView(x)) {
    // A record of an earlier version of CloudLedger: Microsoft never had it.
    case "archived":
      return null;
    case "not_returned":
      return { state: "not_reported", label: "No longer returned by Azure Advisor", readAt };
    case "closed_in_microsoft":
      return {
        state: "resolved",
        label: `${ADVISOR_STATUS_LABEL[x.providerStatus as AdvisorProviderStatus]} in Azure Advisor`,
        readAt,
      };
    default:
      return x.providerStatus
        ? {
            state: "active",
            label: `${ADVISOR_STATUS_LABEL[x.providerStatus as AdvisorProviderStatus] ?? x.providerStatus} in Azure Advisor`,
            readAt,
          }
        : { state: "active", label: "Returned by Azure Advisor", readAt };
  }
}

/** Defender's own state of an assessment, as last read. */
export function defenderMicrosoftState(
  f: Pick<Finding, "providerStatus" | "isCurrent" | "retiredAt" | "lastObservedAt">,
): MicrosoftState | null {
  const readAt = f.lastObservedAt || null;
  switch (recordView(f)) {
    case "archived":
      return null;
    case "not_returned":
      return { state: "not_reported", label: "No longer returned by Defender", readAt };
    case "closed_in_microsoft":
      return { state: "resolved", label: "Healthy in Defender", readAt };
    default:
      return f.providerStatus
        ? { state: "active", label: `${f.providerStatus} in Defender`, readAt }
        : { state: "not_reported", label: "Defender state not reported", readAt };
  }
}

/**
 * What is said where a record has no resource in CloudLedger. Only Microsoft's own ID shows that
 * it concerns the whole subscription; without that, the resource is just not known here.
 */
export function withoutResource(armId: string | null): string {
  return /^\/subscriptions\/[^/]+\/providers\/microsoft\.(advisor|security)\//i.test(armId ?? "")
    ? "Concerns the subscription"
    : "Resource not in the inventory";
}

/** The team's own status in words that cannot be read as Microsoft's. */
export const TEAM_STATUS_LABELS: Record<
  AlertWorkflowStatus | FindingStatus | RecommendationStatus,
  string
> = {
  open: "Open for team review",
  acknowledged: "Acknowledged by your team",
  in_progress: "In progress with your team",
  resolved: "Closed by your team",
  dismissed: "Dismissed by your team",
  completed: "Completed by your team",
  accepted_risk: "Risk accepted by your team",
  false_positive: "False positive for your team",
};

/** Statuses somebody still has to work on; the others close the item for your team. */
export const TEAM_OPEN_STATUSES: readonly string[] = ["open", "acknowledged", "in_progress"];

/** Label of a stored team status; null for one this version does not know. */
export function teamStatusLabel(status: string): string | null {
  return Object.hasOwn(TEAM_STATUS_LABELS, status)
    ? TEAM_STATUS_LABELS[status as keyof typeof TEAM_STATUS_LABELS]
    : null;
}
