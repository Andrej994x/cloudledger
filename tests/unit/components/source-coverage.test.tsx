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
              resource_health: { status: "available", lastCompleteAt: "2026-12-14T10:00:00Z" },
              service_health: { status: "available" },
            },
          }),
          connection({ id: "c", status: "disabled" }),
        ]}
      />,
    );
    const note = screen.getByTestId("health-source-coverage");
    expect(note).toHaveTextContent("Resource Health: collected for every connection");
    expect(note).toHaveTextContent(
      "Service Health: complete read for 1 of 2 connections (1 unavailable)",
    );
    expect(note).toHaveTextContent("that is not the same as no incidents");
  });

  it("never counts the connect-time check as collected (UI-2)", () => {
    const check = { status: "available" as const, checkedAt: "2026-12-11T14:12:53Z" };
    render(
      <SourceCoverage
        connections={[
          connection({
            id: "lab2",
            status: "pending",
            capabilities: {
              resource_health: { ...check, source: "connection_check" },
              service_health: { ...check, source: "connection_check" },
            },
          }),
        ]}
      />,
    );
    const note = screen.getByTestId("health-source-coverage");
    expect(note).not.toHaveTextContent("collected for every connection");
    expect(note).toHaveTextContent(
      "Resource Health: complete read for 0 of 1 connection (1 not collected yet)",
    );
    expect(note).toHaveTextContent(
      "Service Health: complete read for 0 of 1 connection (1 not collected yet)",
    );
  });

  it("names incomplete and failed reads, and an incomplete latest read after a complete one", () => {
    render(
      <SourceCoverage
        connections={[
          connection({
            id: "a",
            capabilities: {
              resource_health: { status: "partial", checkedAt: "2026-12-15T10:00:00Z" },
              service_health: {
                status: "error",
                checkedAt: "2026-12-15T10:00:00Z",
                lastCompleteAt: "2026-12-14T10:00:00Z",
              },
            },
          }),
          connection({
            id: "b",
            capabilities: {
              resource_health: { status: "error" },
              service_health: { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" },
            },
          }),
        ]}
      />,
    );
    const note = screen.getByTestId("health-source-coverage");
    expect(note).toHaveTextContent(
      "Resource Health: complete read for 0 of 2 connections (1 failed, 1 incomplete)",
    );
    expect(note).toHaveTextContent(
      "Service Health: complete read for 2 of 2 connections (1 with an incomplete latest read)",
    );
  });

  it("renders nothing without active connections", () => {
    const { container } = render(<SourceCoverage connections={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
