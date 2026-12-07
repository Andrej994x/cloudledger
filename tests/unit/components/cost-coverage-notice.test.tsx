import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CostCoverageNotice } from "@/features/shared/cost-coverage-notice";
import type { CapabilityStatus } from "@/lib/domain/types";

const connections: {
  id: string;
  displayName: string;
  capabilities: Record<string, CapabilityStatus>;
}[] = [];
vi.mock("@/lib/data/hooks", () => ({ useConnections: () => ({ data: connections }) }));
vi.mock("@/lib/data/workspace-context", () => ({ useHref: () => (p: string) => `/app${p}` }));

describe("CostCoverageNotice (F-503, F-504)", () => {
  it("renders nothing when every connection's costs are available", () => {
    connections.splice(0, connections.length, {
      id: "a",
      displayName: "Contoso",
      capabilities: { costs: { status: "available" } },
    });
    const { container } = render(<CostCoverageNotice clientId={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names each connection whose cost data is incomplete or unavailable", () => {
    connections.splice(
      0,
      connections.length,
      {
        id: "a",
        displayName: "Contoso",
        capabilities: {
          costs: { status: "partial", message: "Costs could not be read for 1 of 2 subscriptions" },
        },
      },
      {
        id: "b",
        displayName: "Fabrikam",
        capabilities: { costs: { status: "missing_permission" } },
      },
      { id: "c", displayName: "Northwind", capabilities: { costs: { status: "available" } } },
    );
    render(<CostCoverageNotice clientId={null} />);
    const note = screen.getByRole("status");
    expect(note).toHaveTextContent("Cost data is incomplete");
    expect(note).toHaveTextContent("these 2 connections");
    expect(note).toHaveTextContent(
      "Contoso: costs incomplete — Costs could not be read for 1 of 2",
    );
    expect(note).toHaveTextContent("Fabrikam: costs missing permission");
    expect(note).not.toHaveTextContent("Northwind");
  });
});
