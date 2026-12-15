import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  SubscriptionStateBadge,
  SubscriptionStates,
  subscriptionStateText,
} from "@/features/shared/subscription-state";

/** F-08 (OD-30-4): Microsoft's subscription state, unchanged, per subscription, never inferred. */
describe("subscription state (F-08)", () => {
  it("shows Microsoft's value unchanged, including unknown values, and 'Not returned' for none", () => {
    expect(subscriptionStateText("Warned")).toBe("Warned");
    expect(subscriptionStateText("PastDue")).toBe("PastDue");
    expect(subscriptionStateText("SomeFutureState")).toBe("SomeFutureState");
    expect(subscriptionStateText(null)).toBe("Not returned");
    expect(subscriptionStateText("  ")).toBe("Not returned");
    render(<SubscriptionStateBadge state="Warned" />);
    expect(screen.getByTestId("subscription-state")).toHaveTextContent(/^Warned$/);
    expect(screen.getByTestId("subscription-state").getAttribute("title")).toContain(
      "as returned by Microsoft",
    );
  });

  it("lists several subscriptions one by one, never one combined state", () => {
    render(
      <SubscriptionStates
        subscriptions={[
          { id: "1", displayName: "Prod", state: "Enabled", isSelected: true },
          { id: "2", displayName: "Lab", state: "Warned", isSelected: true },
          { id: "3", displayName: "Old", state: "Disabled", isSelected: false },
        ]}
        compact
      />,
    );
    const line = screen.getByTestId("subscription-states");
    expect(line).toHaveTextContent(
      "Azure subscription state: Lab Warned · Old Disabled · 1 Enabled",
    );
    expect(line).not.toHaveTextContent(/cause|because|failed/i);
  });

  it("compact shows nothing when every subscription is Enabled", () => {
    const { container } = render(
      <SubscriptionStates
        subscriptions={[{ id: "1", displayName: "Prod", state: "Enabled", isSelected: true }]}
        compact
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
