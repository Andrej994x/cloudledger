import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("renders nothing for fresh data or a disabled connection, and 'No complete read yet' when a read ran but none completed (F-02)", () => {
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
    expect(screen.getByText(/No complete read yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Not yet collected/)).toBeNull();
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

// CX-R1-06: an open page advances with time; no new data or synchronization is needed.
describe("freshness advances with time on an open page", () => {
  afterEach(() => vi.useRealTimers());

  it("a connection becomes stale while displayed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00Z"));
    const connection = {
      status: "active" as const,
      capabilities: {
        costs: { status: "available" as const, lastCompleteAt: "2026-12-11T12:01:00Z" },
      },
    };
    render(<ConnectionFreshnessNote connection={connection} staleAfterHours={48} />);
    expect(screen.queryByTestId("connection-freshness")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(screen.getByTestId("connection-freshness")).toHaveTextContent("Stale data: costs");
  });
});

// CX-R1-07: never checked and never collected are distinguishable in the details.
describe("never checked vs never collected", () => {
  it("renders distinct lines", () => {
    const now = new Date();
    const { rerender } = render(
      <CapabilityFreshnessLine f={capabilityFreshness("defender", undefined, now, 48)!} />,
    );
    expect(screen.getByText("Not read yet")).toBeInTheDocument();
    rerender(
      <CapabilityFreshnessLine
        f={capabilityFreshness("defender", { status: "error" }, now, 48)!}
      />,
    );
    expect(screen.getByText("Latest read failed; no complete read yet")).toBeInTheDocument();
  });

  // F-02 (CBD-31): a partial read is never "not yet collected"; no timestamp is invented.
  it("names a partial read, a not-permitted read and the connect-time check apart", () => {
    const now = new Date();
    const { rerender } = render(
      <CapabilityFreshnessLine
        f={capabilityFreshness(
          "metrics",
          { status: "partial", checkedAt: "2026-12-15T09:15:09Z" },
          now,
          48,
        )!}
      />,
    );
    const line = screen.getByTestId("capability-no-complete-read");
    expect(line).toHaveTextContent("Partial read; data from it is stored; no complete read yet");
    expect(line).toHaveTextContent("latest attempt");
    rerender(
      <CapabilityFreshnessLine
        f={capabilityFreshness("metrics", { status: "partial" }, now, 48)!}
      />,
    );
    expect(screen.getByTestId("capability-no-complete-read")).not.toHaveTextContent(
      "latest attempt",
    );
    rerender(
      <CapabilityFreshnessLine
        f={capabilityFreshness("defender", { status: "missing_permission" }, now, 48)!}
      />,
    );
    expect(screen.getByText("Latest read not permitted; no complete read yet")).toBeInTheDocument();
    rerender(
      <CapabilityFreshnessLine
        f={capabilityFreshness(
          "defender",
          { status: "available", source: "connection_check" },
          now,
          48,
        )!}
      />,
    );
    expect(screen.getByText("Not read yet")).toBeInTheDocument();
  });

  it("the connection note says 'Not read yet' when nothing was ever checked", () => {
    render(
      <ConnectionFreshnessNote
        connection={{ status: "active", capabilities: {} }}
        staleAfterHours={48}
      />,
    );
    expect(screen.getByText(/Not read yet/)).toBeInTheDocument();
  });
});
