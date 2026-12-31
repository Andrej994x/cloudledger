"use client";

import type { SortBy } from "@/lib/data/repository";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useMediaQuery } from "@/lib/use-media-query";
import { COMPACT_PAGE_SIZE, pageCount, usePage } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import { PagedResults, type Pagination } from "./pagination";

const USUAL_ORDER: string[] = [];

/**
 * The table keeps the value of a cell for as long as its row exists, so a name that loads after
 * the rows would stay "…" and sort as "…" (C71-B6). New columns therefore get new rows.
 */
const rowsFor = <T,>(data: T[], columns: ColumnDef<T, unknown>[]): T[] =>
  columns.length ? [...data] : data;

/** Sorting state of a list that the repository sorts; `sort` is undefined for the usual order. */
export function useServerSorting<Field extends string>(initial: { field: Field; desc: boolean }) {
  const [sorting, onSortingChange] = useState<SortingState>([
    { id: initial.field, desc: initial.desc },
  ]);
  const first = sorting[0];
  const sort: SortBy<Field> | undefined = first && {
    field: first.id as Field,
    direction: first.desc ? "desc" : "asc",
  };
  return { sort, serverSorting: { sorting, onSortingChange } };
}

export interface ServerSorting {
  sorting: SortingState;
  onSortingChange: (s: SortingState) => void;
}

/**
 * Data table with sorting and pagination. Client-side by default; pass `pagination` and
 * `serverSorting` to drive both from the repository (large inventories).
 */
export function DataTable<T>({
  data,
  columns,
  isLoading,
  busy,
  empty,
  rowHref,
  getRowId,
  pagination,
  serverSorting,
  pageSize = COMPACT_PAGE_SIZE,
  filterKey = "",
  caption,
  className,
  dense,
  columnVisibility,
  narrowOrder,
}: {
  data: T[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- column value types vary per column
  columns: ColumnDef<T, any>[];
  isLoading?: boolean;
  /** The next page is being read; the rows on screen are the ones of the page before. */
  busy?: boolean;
  empty?: ReactNode;
  rowHref?: (row: T) => string | null;
  getRowId?: (row: T) => string;
  serverSorting?: ServerSorting;
  pageSize?: number;
  caption?: string;
  className?: string;
  dense?: boolean;
  /** Hidden columns map to false (column selection). */
  columnVisibility?: VisibilityState;
  /**
   * Column ids that come first on a phone, where the table scrolls sideways. The other columns
   * follow in their usual order; no column is left out.
   */
  narrowOrder?: string[];
} & (
  | {
      /** Pages read from the repository. */
      pagination: Pagination;
      filterKey?: undefined;
    }
  | {
      pagination?: undefined;
      /**
       * The table pages `data` itself. The key names the search, the filters and the scope behind
       * it (`useListKey`): with another key the table starts on page 1.
       */
      filterKey: string;
    }
)) {
  const router = useRouter();
  const [sorting, setSorting] = useState<SortingState>([]);
  const own = usePage(`${filterKey}|${JSON.stringify(sorting)}`, pageSize);
  const pager: Pagination = pagination ?? {
    ...own,
    page: Math.min(own.page, pageCount(data.length, own.pageSize)),
    total: data.length,
  };
  const narrow = useMediaQuery("(max-width: 47.99rem)");
  const current = useMemo(() => rowsFor(data, columns), [data, columns]);
  // TanStack Table returns non-memoizable functions; React Compiler skips this component,
  // which is the intended behaviour (the table re-renders from its own state).
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: current,
    columns,
    getRowId,
    state: {
      sorting: serverSorting?.sorting ?? sorting,
      columnVisibility: columnVisibility ?? {},
      columnOrder: (narrow && narrowOrder) || USUAL_ORDER,
      pagination: { pageIndex: pager.page - 1, pageSize: pager.pageSize },
    },
    onSortingChange: (updater) => {
      const current = serverSorting?.sorting ?? sorting;
      const next = typeof updater === "function" ? updater(current) : updater;
      if (serverSorting) serverSorting.onSortingChange(next);
      else setSorting(next);
    },
    // One page of a longer list is not sorted here: that would order the page, not the list.
    enableSorting: !pagination || !!serverSorting,
    manualSorting: !!serverSorting,
    manualPagination: !!pagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: serverSorting ? undefined : getSortedRowModel(),
    getPaginationRowModel: pagination ? undefined : getPaginationRowModel(),
    // The page is held here: a refetch or the clock of the page must not send it back to 1.
    autoResetPageIndex: false,
  });

  const rows = table.getRowModel().rows;

  return (
    <PagedResults
      pagination={pager}
      busy={busy}
      label={caption ?? "Table"}
      className={cn("rounded-lg border bg-card", className)}
      footerClassName="border-t"
    >
      <Table stickyHeader={rows.length > 10}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <TableHeader>
          {table.getHeaderGroups().map((hg) => (
            <TableRow key={hg.id} className="hover:bg-transparent">
              {hg.headers.map((h) => {
                const sortable = h.column.getCanSort();
                const dir = h.column.getIsSorted();
                const meta = h.column.columnDef.meta as { className?: string } | undefined;
                return (
                  <TableHead
                    key={h.id}
                    className={cn(meta?.className, "align-middle")}
                    aria-sort={
                      dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined
                    }
                  >
                    {h.isPlaceholder ? null : sortable ? (
                      <button
                        type="button"
                        onClick={h.column.getToggleSortingHandler()}
                        className="-mx-1 inline-flex min-h-6 items-center gap-1 rounded px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-9"
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        {dir === "asc" ? (
                          <ArrowUp aria-hidden className="size-3" />
                        ) : dir === "desc" ? (
                          <ArrowDown aria-hidden className="size-3" />
                        ) : (
                          <ArrowUpDown aria-hidden className="size-3 opacity-40" />
                        )}
                      </button>
                    ) : (
                      flexRender(h.column.columnDef.header, h.getContext())
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {isLoading ? (
            Array.from({ length: 6 }, (_, i) => (
              <TableRow key={i}>
                <TableCell colSpan={columns.length}>
                  <Skeleton className="h-5 w-full" />
                </TableCell>
              </TableRow>
            ))
          ) : rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell
                colSpan={columns.length}
                className="py-10 text-center text-muted-foreground"
              >
                {/* Centred in the visible part of a table that is wider than its box. */}
                <div className="sticky left-5 w-[calc(100cqw-2.5rem)]">
                  {empty ?? "No results."}
                </div>
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => {
              const href = rowHref?.(row.original) ?? null;
              return (
                <TableRow
                  key={row.id}
                  className={cn(href && "cursor-pointer")}
                  onClick={(e) => {
                    if (!href) return;
                    const el = e.target as HTMLElement;
                    if (el.closest("a,button,input,[role=checkbox],[role=menuitem]")) return;
                    router.push(href);
                  }}
                >
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta as { className?: string } | undefined;
                    return (
                      <TableCell key={cell.id} className={cn(dense && "py-1.5", meta?.className)}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>
    </PagedResults>
  );
}
