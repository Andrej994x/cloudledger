import type { Subscription } from "./types";

/**
 * Which subscriptions of an Azure connection are read (owner request 2026-12-26). A subscription
 * is read after somebody chose it, or after somebody chose that the connection includes new ones.
 */
export interface SubscriptionCounts {
  total: number;
  monitored: number;
  /** Found, and nobody decided yet. Nothing is read from them. */
  waiting: number;
}

type Row = Pick<Subscription, "isSelected" | "choice">;

export function subscriptionCounts(list: readonly Row[]): SubscriptionCounts {
  return {
    total: list.length,
    monitored: list.filter((s) => s.isSelected).length,
    waiting: list.filter((s) => s.choice === "waiting").length,
  };
}

/** What is decided about a subscription, as `choose_subscriptions` compares it. */
export type SubscriptionDecision = "waiting" | "monitored" | "excluded";
export const decisionOf = (s: Row): SubscriptionDecision =>
  s.choice === "waiting" ? "waiting" : s.isSelected ? "monitored" : "excluded";

/** Nothing of the connection is read before the first choice. */
export const awaitsChoice = (c: SubscriptionCounts): boolean => c.waiting > 0 && c.monitored === 0;

/** Whether a subscription is read, as the tables say it. */
export const monitoredText = (s: Row): string =>
  s.isSelected ? "Yes" : s.choice === "waiting" ? "Waiting for a choice" : "Excluded";

/** `1 subscription`, `3 subscriptions`. */
export const subscriptionsText = (n: number, kind = ""): string =>
  `${n} ${kind ? `${kind} ` : ""}subscription${n === 1 ? "" : "s"}`;
