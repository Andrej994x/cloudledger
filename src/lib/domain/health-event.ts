import type { HealthEvent } from "./types";

export function serviceEnd(start: string | null, end: string | null) {
  return start && end && !end.startsWith("0001-") && Date.parse(end) >= Date.parse(start)
    ? end
    : null;
}

// Legacy service rows use "available" to mark a closed window, even without a known end.
// That marker says nothing about resource availability or Microsoft's current status.
export function eventClosed(e: HealthEvent) {
  return !!e.resolvedAt || (e.source === "service_health" && e.healthState === "available");
}

export function serviceWindowLabel(e: HealthEvent) {
  return eventClosed(e) ? "Ended" : "In effect";
}

/**
 * O-1: Microsoft's status of a service event and, apart from it, why CloudLedger lists it in the
 * history. The end of an impact window is a date, not Microsoft's word that the event is over,
 * and an event Microsoft stopped returning keeps only the last status that was read.
 */
export function serviceEventState(e: HealthEvent): string {
  if (!e.providerStatus) return serviceWindowLabel(e);
  const status = `${e.providerStatus} (Microsoft)`;
  if (!eventClosed(e) || e.providerStatus === "Resolved") return status;
  return e.resolvedAt
    ? `${status}, impact window ended`
    : `No longer returned by Microsoft, last status ${e.providerStatus}`;
}

/**
 * D-2: the end date Microsoft gives for an event's impact window, for display. It is a date, not
 * a confirmation: an event may stay Active after it, or carry one years ahead (a retirement).
 * Whether an event is mitigated is only Microsoft's own status (`providerStatus`).
 */
export function impactWindowEnd(
  e: Pick<HealthEvent, "eventType" | "impactEndAt">,
  format: (iso: string) => string,
): string | null {
  if (!e.impactEndAt) return null;
  return e.eventType === "PlannedMaintenance"
    ? `window ends ${format(e.impactEndAt)}`
    : `impact window end date (Microsoft) ${format(e.impactEndAt)}`;
}

export function overlapsPeriod(e: HealthEvent, from: string, to: string) {
  const start = e.startedAt.slice(0, 10);
  if (start > to) return false;
  if (e.resolvedAt) return e.resolvedAt.slice(0, 10) >= from;
  // With no known end, a closed event is evidenced only in its start period.
  return !eventClosed(e) || start >= from;
}
