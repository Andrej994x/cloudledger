import { readFileSync } from "node:fs";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CapabilityCheckList } from "@/features/connections/capability-status";
import { CAPABILITIES } from "@/lib/domain/types";

describe("connect-time capability check (G-02)", () => {
  it("lists every capability with its result, and unchecked ones as not checked", () => {
    render(
      <CapabilityCheckList
        capabilities={{
          inventory: { status: "available", message: "Read-only check succeeded." },
          costs: {
            status: "missing_permission",
            message: "Azure returned HTTP 403. Assign the Cost Management Reader role.",
          },
        }}
      />,
    );
    const list = screen.getByRole("list", { name: "Capability check" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(CAPABILITIES.length);
    expect(screen.getByTestId("capability-inventory")).toHaveTextContent("Available");
    expect(screen.getByTestId("capability-costs")).toHaveTextContent(
      /Missing permission.*Cost Management Reader/,
    );
    // Nothing is shown as available without a result.
    expect(screen.getByTestId("capability-metrics")).toHaveTextContent("Not checked yet");
  });

  it("keeps the database-writing recorder out of client-callable Server Actions", () => {
    const actions = readFileSync("src/server/connection-actions.ts", "utf8");
    expect(actions.startsWith('"use server"')).toBe(true);
    expect(actions).not.toMatch(/export\s+(async\s+)?function\s+recordConnectionCheck/);
    const recorder = readFileSync("src/server/connection-check.ts", "utf8");
    expect(recorder.startsWith('import "server-only"')).toBe(true);
    expect(recorder).not.toMatch(/^\s*["']use server["'];?\s*$/m);
  });
});
