import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SimpleTable } from "@/features/reports/report-parts";

/** A printed report has every row; the pages are for the screen only. */
Element.prototype.scrollIntoView = vi.fn();
const table = (n: number) =>
  render(
    <SimpleTable
      rows={Array.from({ length: n }, (_, i) => `row ${i + 1}`)}
      columns={[{ header: "Name", cell: (r) => r }]}
    />,
  );
const onScreen = (row: HTMLElement) => !row.classList.contains("hidden");
const body = () => screen.getAllByRole("row", { hidden: true }).slice(1);

describe("tables of a report", () => {
  it("shows 25 rows of 60 and keeps the others for the paper", () => {
    table(60);
    expect(body()).toHaveLength(60);
    expect(body().filter(onScreen)).toHaveLength(25);
    for (const row of body().filter((r) => !onScreen(r)))
      expect(row).toHaveClass("print:table-row");
    fireEvent.click(screen.getByRole("button", { name: "Last page" }));
    expect(
      body()
        .filter(onScreen)
        .map((r) => r.textContent),
    ).toEqual(Array.from({ length: 10 }, (_, i) => `row ${51 + i}`));
    expect(body()).toHaveLength(60);
  });

  it("says so when it does not hold every record", () => {
    table(201);
    expect(body()).toHaveLength(200);
    expect(screen.getByText(/201/)).toBeInTheDocument();
  });
});
