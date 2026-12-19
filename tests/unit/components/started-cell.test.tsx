import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StartedCell } from "@/features/connections/started-cell";
import { formatDate } from "@/lib/domain/format";

/** Sync history "Started" (CBD-29 Step A): no fabricated start time for a job not started. */
describe("StartedCell", () => {
  it("shows the start time of a job that started", () => {
    const startedAt = "2026-12-15T09:15:09Z";
    render(
      <StartedCell job={{ startedAt, status: "partial", runAfter: "2026-12-15T09:14:23Z" }} />,
    );
    expect(screen.getByText(formatDate(startedAt, { time: true }))).toBeInTheDocument();
  });

  it("says a queued job has not started and when it may run", () => {
    const runAfter = "2026-12-15T09:45:30Z";
    render(<StartedCell job={{ startedAt: null, status: "queued", runAfter }} />);
    expect(screen.getByTestId("job-not-started")).toHaveTextContent(
      `Not started · runs after ${formatDate(runAfter, { time: true })}`,
    );
  });

  it("shows no time for a job cancelled before it started", () => {
    render(
      <StartedCell
        job={{ startedAt: null, status: "cancelled", runAfter: "2026-12-15T09:45:30Z" }}
      />,
    );
    expect(screen.getByTestId("job-not-started")).toHaveTextContent(/^Not started$/);
  });
});
