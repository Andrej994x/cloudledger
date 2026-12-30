import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CostCoverageNotice } from "@/features/shared/cost-coverage-notice";
import { CostEmpty, CostIncompleteNote } from "@/features/shared/cost-read";
import { costReadSummary } from "@/lib/domain/cost-read";
import type { CapabilityStatus, Connection, Subscription } from "@/lib/domain/types";
import { connection } from "../factories";

const NOW = new Date("2026-12-15T12:00:00Z");
const connections: Connection[] = [];
const subscriptions: Subscription[] = [];
vi.mock("@/lib/data/hooks", () => ({
  useConnections: () => ({ data: connections }),
  useSubscriptions: () => ({ data: subscriptions }),
}));
vi.mock("@/lib/data/use-now", () => ({ useNow: () => NOW }));
vi.mock("@/lib/data/workspace-context", () => ({
  useHref: () => (p: string) => `/app${p}`,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));

const COMPLETE: CapabilityStatus = { status: "available", lastCompleteAt: "2026-12-15T08:00:00Z" };
const THROTTLED: CapabilityStatus = {
  status: "error",
  message: "Azure is limiting requests (throttling, HTTP 429). CloudLedger waited and retried",
  checkedAt: "2026-12-15T09:15:09Z",
};
/** Opens "View details" and returns its content. */
const openDetails = () => {
  fireEvent.click(screen.getByRole("button", { name: /View details/ }));
  return screen.getByRole("dialog");
};
const conn = (id: string, name: string, costs?: CapabilityStatus) =>
  connection({ id, displayName: name, capabilities: costs ? { costs } : {} });
const set = (...cs: Connection[]) => connections.splice(0, connections.length, ...cs);

describe("CostCoverageNotice (F-503, F-504, F-01)", () => {
  it("renders nothing when every connection's costs were completely and recently read", () => {
    set(conn("a", "Contoso", COMPLETE));
    const { container } = render(<CostCoverageNotice clientId={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names each connection whose cost read is incomplete, failed, throttled or unavailable", () => {
    set(
      conn("a", "Contoso", {
        status: "partial",
        message: "Costs could not be read for 1 of 2 subscriptions",
      }),
      conn("b", "Fabrikam", { status: "missing_permission" }),
      conn("c", "Northwind", COMPLETE),
      conn("d", "Lab", THROTTLED),
      conn("e", "Never"),
    );
    render(<CostCoverageNotice clientId={null} />);
    const note = screen.getByTestId("cost-coverage-notice");
    // C7.3: one short sentence per connection; Azure's own message is in the details.
    expect(note).toHaveTextContent("Cost data is incomplete");
    expect(note).toHaveTextContent("Contoso: Only part of the data could be read.");
    expect(note).toHaveTextContent("Fabrikam: The connection does not have permission to read it.");
    expect(note).toHaveTextContent("Lab: Azure limited the request.");
    expect(note).toHaveTextContent("Never: Not read yet.");
    expect(note).not.toHaveTextContent("Northwind");
    expect(note).not.toHaveTextContent("HTTP 429");
    const details = openDetails();
    expect(details).toHaveTextContent("Costs could not be read for 1 of 2 subscriptions");
    expect(details).toHaveTextContent(THROTTLED.message!);
  });

  it("names a stale complete read and a failed latest attempt after a complete read", () => {
    set(
      conn("a", "Old", { status: "available", lastCompleteAt: "2026-12-10T08:00:00Z" }),
      conn("b", "Retry", { ...THROTTLED, lastCompleteAt: "2026-12-15T07:00:00Z" }),
    );
    render(<CostCoverageNotice clientId={null} />);
    const note = screen.getByTestId("cost-coverage-notice");
    expect(note).toHaveTextContent(
      /^Cost data is not current\..*Old: Last complete read 5 days ago\./,
    );
    expect(note).toHaveTextContent(
      /Retry: Last complete read .* ago\. The latest attempt did not complete\. Azure limited the request\./,
    );
  });
});

describe("one connection takes one line", () => {
  const text = (costs?: CapabilityStatus) => {
    set(conn("a", "Contoso", costs));
    const { unmount } = render(<CostCoverageNotice clientId={null} />);
    const note = screen.getByTestId("cost-coverage-notice");
    const said = note.textContent;
    expect(within(note).queryByRole("list")).toBeNull();
    unmount();
    return said;
  };
  it("says unavailable, incomplete or old, with the reason and without a false zero", () => {
    expect(text(THROTTLED)).toMatch(/^Cost data is unavailable\.\s?Azure limited the request\./);
    expect(text({ status: "partial" })).toMatch(/^Cost data is incomplete\.\s?Only part/);
    expect(text()).toMatch(/^Cost data is unavailable\.\s?Not read yet\./);
    expect(text({ status: "available", lastCompleteAt: "2026-12-10T08:00:00Z" })).toMatch(
      /^Cost data is not current\.\s?Last complete read 5 days ago\./,
    );
  });
});

describe("CostEmpty and CostIncompleteNote (F-01)", () => {
  const summary = (...cs: Connection[]) => costReadSummary(cs, { uncovered: 0 }, NOW, 48);

  it("an empty complete read is 'None returned'; every other empty state names its reason", () => {
    const cases: [Connection[], string][] = [
      [[conn("a", "A", COMPLETE)], "None returned"],
      [[conn("a", "A", THROTTLED)], "Cost read limited by Azure"],
      [[conn("a", "A", { status: "error", message: "boom" })], "Cost read failed"],
      [[conn("a", "A", { status: "partial" })], "Cost read incomplete"],
      [[conn("a", "A", { status: "missing_permission" })], "Costs unavailable"],
      [[conn("a", "A")], "Costs not read yet"],
      [[conn("a", "A", COMPLETE), conn("b", "B")], "Incomplete cost data"],
      [[], "No cloud connection"],
    ];
    for (const [cs, label] of cases) {
      const { unmount } = render(<CostEmpty read={summary(...cs)} compact />);
      const el = screen.getByTestId("cost-empty");
      expect(el).toHaveTextContent(label);
      expect(el).not.toHaveTextContent(/no spend|\b0\.00\b|free/i);
      unmount();
    }
  });

  it("the full empty text never claims no costs unless the read was complete", () => {
    render(<CostEmpty read={summary(conn("a", "A", THROTTLED))} />);
    expect(screen.getByTestId("cost-empty")).not.toHaveTextContent("returned no costs");
  });

  it("amounts of an incompletely read scope carry a note; a complete read carries none", () => {
    const { container, rerender } = render(
      <CostIncompleteNote read={summary(conn("a", "A", COMPLETE))} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<CostIncompleteNote read={summary(conn("a", "A", COMPLETE), conn("b", "B"))} />);
    expect(screen.getByTestId("cost-read-note")).toHaveTextContent(
      "Complete Azure Cost Management read for 1 of 2 connections",
    );
  });
});
