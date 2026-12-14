import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HealthBadge, SeverityBadge } from "@/components/shared/badges";
import { FormField } from "@/components/shared/form-field";
import { CurrencyAmounts } from "@/components/shared/money";
import { DataUnavailable, EmptyState, ErrorState } from "@/components/shared/states";

describe("missing data is never shown as zero", () => {
  it("DataUnavailable states the reason instead of a number", () => {
    render(<DataUnavailable reason="Cost Management Reader is not assigned." />);
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent("Data unavailable");
    expect(note).toHaveTextContent("Cost Management Reader is not assigned.");
    expect(note).not.toHaveTextContent(/\b0\b/);
  });

  it("CurrencyAmounts with no rows says so rather than rendering 0", () => {
    render(<CurrencyAmounts totals={{}} />);
    expect(screen.getByText("No cost data")).toBeInTheDocument();
    expect(screen.queryByText(/0[.,]00/)).not.toBeInTheDocument();
  });
});

describe("CurrencyAmounts", () => {
  it("lists each currency separately and never sums them", () => {
    const { container } = render(<CurrencyAmounts totals={{ EUR: 571, USD: 61.7 }} />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/€\s?571/);
    expect(text).toMatch(/\$\s?61\.7/);
    // 571 + 61.7 = 632.7 must not appear anywhere.
    expect(text).not.toContain("632");
  });

  it("puts the largest absolute amount first", () => {
    const { container } = render(<CurrencyAmounts totals={{ USD: 10, EUR: 900 }} />);
    const text = container.textContent ?? "";
    expect(text.indexOf("€")).toBeLessThan(text.indexOf("$"));
  });
});

describe("status is conveyed by text, not colour alone", () => {
  it("SeverityBadge renders a text label", () => {
    render(<SeverityBadge severity="critical" />);
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });

  it("HealthBadge renders a text label for every state", () => {
    for (const [state, label] of [
      ["healthy", "Available"],
      ["warning", "Degraded"],
      ["unhealthy", "Unavailable"],
      ["unknown", "Unknown"],
    ] as const) {
      const { unmount } = render(<HealthBadge state={state} />);
      expect(screen.getByText(label)).toBeInTheDocument();
      unmount();
    }
  });
});

describe("ErrorState", () => {
  it("is announced as an alert and offers a retry", async () => {
    const onRetry = vi.fn();
    render(<ErrorState error={new Error("Network unreachable")} onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Network unreachable");
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("does not leak details of non-Error values", () => {
    render(<ErrorState error={{ secret: "do-not-show" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("do-not-show");
  });
});

describe("EmptyState", () => {
  it("renders title, description and action", () => {
    render(
      <EmptyState
        title="No resources yet"
        description="Connect Azure to discover resources."
        action={<button type="button">Connect Azure</button>}
      />,
    );
    expect(screen.getByText("No resources yet")).toBeInTheDocument();
    expect(screen.getByText("Connect Azure to discover resources.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Azure" })).toBeInTheDocument();
  });
});

describe("FormField", () => {
  it("associates the label with the control", () => {
    render(
      <FormField label="Directory (tenant) ID" htmlFor="tenant">
        <input id="tenant" />
      </FormField>,
    );
    expect(screen.getByLabelText("Directory (tenant) ID")).toBeInTheDocument();
  });

  it("announces errors and prefers them over hints", () => {
    render(
      <FormField label="Name" htmlFor="n" error="At least 2 characters" hint="Shown to members">
        <input id="n" />
      </FormField>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("At least 2 characters");
    expect(screen.queryByText("Shown to members")).not.toBeInTheDocument();
  });
});
