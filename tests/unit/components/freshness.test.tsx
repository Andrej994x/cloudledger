import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CapabilityFreshnessLine, ConnectionFreshnessNote } from "@/features/connections/freshness";
import { capabilityFreshness } from "@/lib/domain/freshness";

/** C1-13: the freshness note and line render from stored timestamps and the clock only. */
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

describe("ConnectionFreshnessNote", () => {
  it("names the stale capabilities", () => {
    render(
      <ConnectionFreshnessNote
        connection={{
          status: "active",
          capabilities: {
            costs: { status: "available", lastCompleteAt: hoursAgo(100) },
            inventory: { status: "available", lastCompleteAt: hoursAgo(1) },
          },
        }}
        staleAfterHours={48}
      />,
    );
    expect(screen.getByTestId("connection-freshness")).toHaveTextContent(
      /Stale data: costs, last complete .* \(older than 48 hours\)/,
    );
  });

  it("renders nothing for fresh data or a disabled connection, and 'Not yet collected' when nothing completed", () => {
    const { container, rerender } = render(
      <ConnectionFreshnessNote
        connection={{
          status: "active",
          capabilities: { costs: { status: "available", lastCompleteAt: hoursAgo(1) } },
        }}
        staleAfterHours={48}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <ConnectionFreshnessNote
        connection={{
          status: "disabled",
          capabilities: { costs: { status: "available", lastCompleteAt: hoursAgo(500) } },
        }}
        staleAfterHours={48}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <ConnectionFreshnessNote
        connection={{ status: "active", capabilities: { costs: { status: "error" } } }}
        staleAfterHours={48}
      />,
    );
    expect(screen.getByText(/Not yet collected/)).toBeInTheDocument();
  });
});

describe("CapabilityFreshnessLine", () => {
  it("shows stale with the last complete time and age, never zero", () => {
    render(
      <CapabilityFreshnessLine
        f={capabilityFreshness(
          "costs",
          { status: "partial", lastCompleteAt: hoursAgo(72) },
          new Date(),
          48,
        )!}
      />,
    );
    expect(screen.getByText("Stale")).toBeInTheDocument();
    expect(screen.getByText(/Last complete result .* \(3 days ago\)/)).toBeInTheDocument();
  });
});
