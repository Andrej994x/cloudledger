import type { RecommendationCategory } from "@/lib/domain/types";

/**
 * Azure Advisor records as CloudLedger shows them (V1 product contract): Microsoft's values,
 * attributed and unchanged; "not provided" where Microsoft returned nothing usable.
 */

/** Microsoft's Advisor categories and the category labels CloudLedger files them under. */
const CATEGORIES: Record<string, RecommendationCategory> = {
  cost: "cost",
  security: "security",
  highavailability: "reliability",
  performance: "performance",
  operationalexcellence: "operational",
};

/** The category of a raw Advisor category, or null when it is absent or not documented. */
export function advisorCategoryOf(raw: string | null): RecommendationCategory | null {
  return raw ? (CATEGORIES[raw.trim().toLowerCase()] ?? null) : null;
}

/** Rule id of an Advisor record: its raw category, or `advisor.unknown`. */
export function advisorRuleId(raw: string | null): string {
  const c = raw?.trim().toLowerCase();
  return `advisor.${c || "unknown"}`.slice(0, 120);
}

/** The two Advisor savings fields. Microsoft documents the period of neither (P-08). */
export const ADVISOR_SAVINGS_FIELDS = ["savingsAmount", "annualSavingsAmount"] as const;
export type AdvisorSavingsField = (typeof ADVISOR_SAVINGS_FIELDS)[number];

/** Shown with every Advisor savings value: no period is inferred from a field name. */
export const SAVINGS_PERIOD_LABEL = "Period not specified by Microsoft";
/** The same in a table cell. */
export const SAVINGS_PERIOD_SHORT = "period not specified";

/** Limitations stored with every Advisor record that carries a savings estimate (N9). */
export const ADVISOR_SAVINGS_LIMITATIONS =
  "Azure Advisor estimate. Microsoft states that Advisor cost recommendations use overlapping " +
  "datasets, so estimates must not be added together, and describes how savings are calculated " +
  "per recommendation type (rightsizing and shutdown at retail rates without discounts; " +
  "reservations and savings plans at actual rates and usage). See Microsoft's guidance.";

export const ADVISOR_SAVINGS_GUIDANCE_URL =
  "https://learn.microsoft.com/en-us/azure/advisor/advisor-how-to-calculate-total-cost-savings";

/** Advisor states Microsoft documents, and whether each is active. */
export const ADVISOR_STATUSES = [
  "New",
  "InProgress",
  "Completed",
  "Postponed",
  "Dismissed",
] as const;
export type AdvisorProviderStatus = (typeof ADVISOR_STATUSES)[number];

export const ADVISOR_STATUS_LABEL: Record<AdvisorProviderStatus, string> = {
  New: "New",
  InProgress: "In progress",
  Completed: "Completed",
  Postponed: "Postponed",
  Dismissed: "Dismissed",
};
