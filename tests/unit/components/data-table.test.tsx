import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnDef } from "@tanstack/react-table";
import { describe, expect, it, vi } from "vitest";
import { DataTable } from "@/components/shared/data-table";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/demo/inventory",
  useSearchParams: () => new URLSearchParams(),
}));

interface Row {
  id: string;
  name: string;
  cost: number;
}

const rows: Row[] = [
  { id: "1", name: "vm-b", cost: 20 },
  { id: "2", name: "vm-a", cost: 300 },
  { id: "3", name: "vm-c", cost: 5 },
];

const columns: ColumnDef<Row, unknown>[] = [
  { accessorKey: "name", header: "Name" },
  { accessorKey: "cost", header: "Cost" },
];

function bodyNames() {
  const [, ...bodyRows] = screen.getAllByRole("row");
  return bodyRows.map((r) => within(r).getAllByRole("cell")[0]!.textContent);
}

describe("DataTable", () => {
  it("renders a caption, headers and one row per item", () => {
    render(<DataTable filterKey="" data={rows} columns={columns} caption="Resources" />);
    expect(screen.getByRole("table", { name: "Resources" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(bodyNames()).toEqual(["vm-b", "vm-a", "vm-c"]);
  });

  it("sorts by a column and exposes the sort state to assistive technology", async () => {
    render(<DataTable filterKey="" data={rows} columns={columns} />);
    const header = screen.getByRole("columnheader", { name: /Name/ });
    await userEvent.click(within(header).getByRole("button"));
    expect(bodyNames()).toEqual(["vm-a", "vm-b", "vm-c"]);
    expect(header).toHaveAttribute("aria-sort", "ascending");
  });

  it("shows the empty message instead of an empty grid", () => {
    render(
      <DataTable
        filterKey=""
        data={[]}
        columns={columns}
        empty="No resources match these filters."
      />,
    );
    expect(screen.getByText("No resources match these filters.")).toBeInTheDocument();
  });
});
