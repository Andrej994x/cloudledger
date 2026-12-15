"use client";

import { Badge } from "@/components/ui/badge";
import type { Subscription } from "@/lib/domain/types";

/**
 * Microsoft's subscription state (F-08, OD-30-4): the value Azure Resource Manager returned at
 * the last subscription read, shown unchanged, including values CloudLedger does not know. It is
 * context only: it is never inferred from failed reads and never presented as their cause.
 * Several subscriptions are listed one by one, never folded into one state.
 */
export const SUBSCRIPTION_STATE_SOURCE = "Azure subscription state";

/** The state as Microsoft returned it, or that none was returned. */
export function subscriptionStateText(state: string | null | undefined): string {
  const v = state?.trim();
  return v ? v : "Not returned";
}

/** "Enabled" is the ordinary state; anything else (or no value) is shown with emphasis. */
function variant(state: string | null | undefined): "muted" | "warning" {
  return state?.trim().toLowerCase() === "enabled" ? "muted" : "warning";
}

export function SubscriptionStateBadge({ state }: { state: string | null | undefined }) {
  return (
    <Badge
      variant={variant(state)}
      title={`${SUBSCRIPTION_STATE_SOURCE}, as returned by Microsoft at the last subscription read`}
      data-testid="subscription-state"
    >
      {subscriptionStateText(state)}
    </Badge>
  );
}

/**
 * One line per subscription of a connection with Microsoft's state. Subscriptions whose state is
 * "Enabled" are summarized by count only when `compact`; every other state is named.
 */
export function SubscriptionStates({
  subscriptions,
  compact,
}: {
  subscriptions: readonly Pick<Subscription, "id" | "displayName" | "state" | "isSelected">[];
  compact?: boolean;
}) {
  if (subscriptions.length === 0) return null;
  const notEnabled = subscriptions.filter((s) => variant(s.state) !== "muted");
  const enabled = subscriptions.length - notEnabled.length;
  if (compact && notEnabled.length === 0) return null;
  const shown = compact ? notEnabled : subscriptions;
  return (
    <span className="mt-0.5 block text-xs text-muted-foreground" data-testid="subscription-states">
      {SUBSCRIPTION_STATE_SOURCE}:{" "}
      {shown.map((s, i) => (
        <span key={s.id}>
          {i > 0 ? " · " : ""}
          {s.displayName} <SubscriptionStateBadge state={s.state} />
        </span>
      ))}
      {compact && enabled > 0 ? ` · ${enabled} Enabled` : ""}
    </span>
  );
}
