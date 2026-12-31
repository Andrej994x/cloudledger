import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnDef } from "@tanstack/react-table";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataTable } from "@/components/shared/data-table";
import { PagedResults } from "@/components/shared/pagination";
import { usePage, usePagedItems } from "@/lib/use-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

interface Row {
  id: string;
  n: number;
}
/** Shuffled on purpose: only sorting the whole list, not one page, gives the right first row. */
const make = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: (i * 7919) % count }));
const columns: ColumnDef<Row, unknown>[] = [{ accessorKey: "n", header: "Number" }];
const body = () => screen.getAllByRole("row").slice(1);
const first = () => within(body()[0]!).getByRole("cell").textContent;
const button = (name: string) => screen.getByRole("button", { name });
const chooseRows = async (n: number) => {
  await userEvent.click(screen.getByRole("combobox", { name: "Rows per page" }));
  await userEvent.click(screen.getByRole("option", { name: String(n) }));
};

const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockClear();
  Element.prototype.scrollIntoView = scrolled;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

describe("pages of a list", () => {
  it.each([
    [0, 1, null],
    [1, 1, null],
    [10, 10, null],
    [25, 25, "1–25 of 25"],
    [26, 25, "1–25 of 26"],
    [59, 25, "1–25 of 59"],
    [636, 25, "1–25 of 636"],
    [1200, 25, "1–25 of 1,200"],
  ])("%i records: %i rows, footer %s", (count, shown, footer) => {
    render(<DataTable filterKey="" data={make(count)} columns={columns} empty="Nothing here." />);
    expect(body()).toHaveLength(shown);
    if (count === 0) expect(screen.getByText("Nothing here.")).toBeInTheDocument();
    if (footer) expect(screen.getByRole("status")).toHaveTextContent(footer);
    else expect(screen.queryByTestId("pagination")).toBeNull();
    // No page control where there is one page.
    expect(screen.queryAllByRole("button", { name: "Next page" })).toHaveLength(count > 25 ? 1 : 0);
  });

  it.each([26, 59, 636, 1200])(
    "%i records: every one is on exactly one page",
    async (count) => {
      render(
        <DataTable filterKey="" data={make(count)} columns={columns} getRowId={(r) => r.id} />,
      );
      await chooseRows(50);
      const seen: string[] = [];
      for (;;) {
        seen.push(...body().map((r) => r.textContent!));
        const next = screen.queryByRole("button", { name: "Next page" });
        if (!next || (next as HTMLButtonElement).disabled) break;
        fireEvent.click(next);
      }
      expect(seen).toHaveLength(count);
      expect(new Set(seen).size).toBe(count);
    },
    20_000,
  );

  it("another page starts at its first record and takes the focus there", async () => {
    render(<DataTable filterKey="" data={make(59)} columns={columns} caption="Things" />);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect");
    rect.mockReturnValue({ top: -900 } as DOMRect);
    await userEvent.click(button("Next page"));
    rect.mockRestore();
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("group", { name: "Things, page 2 of 3" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("26–50 of 59");
    await userEvent.click(button("Last page"));
    expect(body()).toHaveLength(9);
    expect(button("Next page")).toBeDisabled();
  });

  it("a page can be typed; past the end is the last page, and nothing is not page 0", async () => {
    render(<DataTable filterKey="" data={make(636)} columns={columns} caption="Things" />);
    const field = screen.getByRole("textbox", { name: "Page of Things, 1 to 26" });
    await userEvent.type(field, "12{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent("276–300 of 636");
    await userEvent.click(field);
    await userEvent.type(field, "9000{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent("626–636 of 636");
    for (const typed of ["0{Enter}", "{Backspace}{Enter}", "abc{Enter}", "3{Escape}"]) {
      await userEvent.click(field);
      await userEvent.type(field, typed);
      expect(screen.getByRole("status")).toHaveTextContent("626–636 of 636");
      expect(field).toHaveValue("26");
    }
    // Leaving the field with a number in it opens nothing.
    await userEvent.click(field);
    await userEvent.type(field, "5");
    await userEvent.tab();
    expect(screen.getByRole("status")).toHaveTextContent("626–636 of 636");
  });

  it("three pages need no field: the buttons reach every one", () => {
    render(<DataTable filterKey="" data={make(59)} columns={columns} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
  });

  it("a hundred rows can be shown at once", async () => {
    render(<DataTable filterKey="" data={make(636)} columns={columns} />);
    await chooseRows(100);
    expect(body()).toHaveLength(100);
    expect(screen.getByRole("status")).toHaveTextContent("1–100 of 636");
  });

  it("does not move the page when the start of the list is on the screen", async () => {
    render(<DataTable filterKey="" data={make(59)} columns={columns} />);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect");
    rect.mockReturnValue({ top: 300 } as DOMRect);
    await userEvent.click(button("Next page"));
    rect.mockRestore();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("sorts the whole list and starts it again, not only the page on the screen", async () => {
    render(<DataTable filterKey="" data={make(636)} columns={columns} />);
    await userEvent.click(button("Next page"));
    await userEvent.click(within(screen.getByRole("columnheader")).getByRole("button"));
    expect(screen.getByRole("status")).toHaveTextContent("1–25 of 636");
    const at = [first()];
    await userEvent.click(within(screen.getByRole("columnheader")).getByRole("button"));
    at.push(first());
    expect(at.sort()).toEqual(["0", "635"]);
  });

  it("another filter starts on page 1, a refetch of the same list keeps the page", async () => {
    const { rerender } = render(<DataTable data={make(636)} columns={columns} filterKey="a" />);
    await userEvent.click(button("Next page"));
    rerender(<DataTable data={make(640)} columns={columns} filterKey="a" />);
    expect(screen.getByRole("status")).toHaveTextContent("26–50 of 640");
    rerender(<DataTable data={make(59)} columns={columns} filterKey="b" />);
    expect(screen.getByRole("status")).toHaveTextContent("1–25 of 59");
  });

  it("a page that no longer exists becomes the last one", async () => {
    const { rerender } = render(<DataTable filterKey="" data={make(59)} columns={columns} />);
    await userEvent.click(button("Last page"));
    rerender(<DataTable filterKey="" data={make(26)} columns={columns} />);
    expect(body()).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("26–26 of 26");
  });

  it("another number of rows keeps the first record on the screen", async () => {
    render(<DataTable filterKey="" data={make(636)} columns={columns} />);
    await userEvent.click(button("Next page"));
    const before = first();
    await chooseRows(10);
    expect(screen.getByRole("status")).toHaveTextContent("21–30 of 636");
    expect(body().map((r) => r.textContent)).toContain(before);
  });

  it("a page read from the database is not sorted by itself", () => {
    render(
      <DataTable
        data={make(25)}
        columns={columns}
        pagination={{ page: 2, pageSize: 25, total: 636, onPageChange: vi.fn() }}
      />,
    );
    expect(within(screen.getByRole("columnheader")).queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("26–50 of 636");
  });

  // C71-B6: the table kept the value of a cell for as long as the row existed.
  it("a name that loads after the rows is shown and used for sorting", async () => {
    const rows = [
      { id: "1", client: "c1" },
      { id: "2", client: "c2" },
    ];
    const named = (names: Record<string, string>): ColumnDef<(typeof rows)[number], unknown>[] => [
      { id: "client", header: "Client", accessorFn: (r) => names[r.client] ?? "…" },
    ];
    const { rerender } = render(<DataTable filterKey="" data={rows} columns={named({})} />);
    expect(first()).toBe("…");
    rerender(<DataTable filterKey="" data={rows} columns={named({ c1: "Zeta", c2: "Alpha" })} />);
    expect(body().map((r) => r.textContent)).toEqual(["Zeta", "Alpha"]);
    await userEvent.click(button("Client"));
    expect(body().map((r) => r.textContent)).toEqual(["Alpha", "Zeta"]);
  });

  it("asks for the last page when the database has fewer records than before", () => {
    const onPageChange = vi.fn();
    const at = { page: 5, pageSize: 25, total: 59, onPageChange };
    const { rerender } = render(
      <PagedResults pagination={at} busy>
        x
      </PagedResults>,
    );
    // While the page is being read, the number belongs to the page before.
    expect(onPageChange).not.toHaveBeenCalled();
    rerender(<PagedResults pagination={at}>x</PagedResults>);
    expect(onPageChange).toHaveBeenCalledWith(3);
  });
});

describe("usePage", () => {
  it("a page never survives a change of client, filter or sorting", () => {
    const { result, rerender } = renderHook(({ key }) => usePage(key), {
      initialProps: { key: "client-a" },
    });
    act(() => result.current.onPageChange(4));
    expect(result.current.page).toBe(4);
    rerender({ key: "client-b" });
    expect(result.current.page).toBe(1);
    // Going back starts again too: the page of the earlier visit is forgotten.
    rerender({ key: "client-a" });
    expect(result.current.page).toBe(1);
  });

  it("the chosen number of rows stays when the filter changes", () => {
    const { result, rerender } = renderHook(({ key }) => usePagedItems(make(120), key), {
      initialProps: { key: "a" },
    });
    act(() => result.current.pagination.onPageSizeChange(50));
    rerender({ key: "b" });
    expect(result.current.visible).toHaveLength(50);
  });
});
