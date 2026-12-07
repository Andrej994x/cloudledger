import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SourceCoverage } from "@/features/monitoring/monitoring-page";
import { connection } from "../factories";

describe("SourceCoverage (F-14)", () => {
  it("states per source which connections delivered data", () => {
    render(
      <SourceCoverage
        connections={[
          connection({
            id: "a",
            capabilities: {
              resource_health: { status: "available" },
              service_health: { status: "missing_permission" },
            },
          }),
          connection({
            id: "b",
            capabilities: {
              resource_health: { status: "partial" },
              service_health: { status: "available" },
            },
          }),
          connection({ id: "c", status: "disabled" }),
        ]}
      />,
    );
    const note = screen.getByTestId("health-source-coverage");
    expect(note).toHaveTextContent("Resource Health: collected for every connection");
    expect(note).toHaveTextContent("Service Health: collected for 1 of 2 connections");
    expect(note).toHaveTextContent("that is not the same as no incidents");
  });

  it("renders nothing without active connections", () => {
    const { container } = render(<SourceCoverage connections={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
