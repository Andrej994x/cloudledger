import type { AlertWorkflowStatus, MonitorAlert } from "./types";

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

/** The team's own status in words that cannot be read as Microsoft's. */
export const TEAM_STATUS_LABELS: Record<AlertWorkflowStatus, string> = {
  open: "Open for team review",
  acknowledged: "Acknowledged by your team",
  in_progress: "In progress with your team",
  resolved: "Closed by your team",
  dismissed: "Dismissed by your team",
};

/** Label of a team status that a record type may not share with alerts. */
export function teamStatusLabel(status: string): string | null {
  return Object.hasOwn(TEAM_STATUS_LABELS, status)
    ? TEAM_STATUS_LABELS[status as AlertWorkflowStatus]
    : null;
}
