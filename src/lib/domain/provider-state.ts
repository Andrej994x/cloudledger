import type { RecordView } from "./types";

/**
 * Which list a finding or recommendation belongs to (`docs/PRODUCT_CONTRACT.md` §3), from the
 * stored provider state only. The customer's workflow status never decides it.
 */
export function recordView(r: {
  retiredAt: string | null;
  providerStatus: string | null;
  isCurrent: boolean;
}): Exclude<RecordView, "all"> {
  if (r.retiredAt) return "archived";
  if (r.isCurrent) return "current";
  if (r.providerStatus === "Healthy" || ADVISOR_CLOSED_STATUSES.includes(r.providerStatus ?? ""))
    return "closed_in_microsoft";
  return "not_returned";
}

/** Advisor states that close a recommendation in Advisor (it is then not current). */
export const ADVISOR_CLOSED_STATUSES: readonly string[] = ["Completed", "Postponed", "Dismissed"];

/** Whether a record belongs to a list view. */
export function inView(
  r: { retiredAt: string | null; providerStatus: string | null; isCurrent: boolean },
  view: RecordView,
): boolean {
  return view === "all" || recordView(r) === view;
}

export const RECORD_VIEW_LABEL: Record<RecordView, string> = {
  current: "Current in Microsoft",
  closed_in_microsoft: "Closed in Microsoft",
  not_returned: "Not returned by Microsoft",
  archived: "Archived",
  all: "All records",
};
