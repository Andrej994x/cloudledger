import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CountValue } from "@/features/shared/read-coverage";
import { readCoverage } from "@/lib/domain/read-coverage";
import { connection } from "../factories";

const NOW = new Date("2026-12-15T12:00:00Z");

describe("CountValue (UI-1, I-5)", () => {
  it("shows why there is no number for a source that was never read", () => {
    const lab2 = connection({
      status: "pending",
      capabilities: {
        defender: {
          status: "available",
          checkedAt: "2026-12-11T14:12:53Z",
          source: "connection_check",
        },
      },
    });
    render(<CountValue count={0} coverage={readCoverage([lab2], "defender", NOW, 48)} />);
    expect(screen.getByTestId("count-unconfirmed")).toHaveTextContent("Not read yet");
    expect(screen.queryByText("0")).toBeNull();
  });

  it("shows zero after a complete read, and stored records always", () => {
    const read = connection({
      capabilities: { advisor: { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" } },
    });
    const never = connection({ capabilities: {} });
    const { rerender } = render(
      <CountValue count={0} coverage={readCoverage([read], "advisor", NOW, 48)} />,
    );
    expect(screen.getByText("0")).toBeInTheDocument();
    rerender(<CountValue count={4} coverage={readCoverage([never], "advisor", NOW, 48)} />);
    expect(screen.getByText("4")).toBeInTheDocument();
  });
});
