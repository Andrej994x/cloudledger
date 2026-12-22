"use client";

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
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatNumber } from "@/lib/domain/format";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

const USUAL_ORDER: string[] = [];

export interface ServerPagination {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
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
  empty,
  rowHref,
  getRowId,
  pagination,
  serverSorting,
  pageSize = 25,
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
  empty?: ReactNode;
  rowHref?: (row: T) => string | null;
  getRowId?: (row: T) => string;
  pagination?: ServerPagination;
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
}) {
  const router = useRouter();
  const [sorting, setSorting] = useState<SortingState>([]);
  const narrow = useMediaQuery("(max-width: 47.99rem)");
  // TanStack Table returns non-memoizable functions; React Compiler skips this component,
  // which is the intended behaviour (the table re-renders from its own state).
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    getRowId,
    state: {
      sorting: serverSorting?.sorting ?? sorting,
      columnVisibility: columnVisibility ?? {},
      columnOrder: (narrow && narrowOrder) || USUAL_ORDER,
    },
    onSortingChange: (updater) => {
      const current = serverSorting?.sorting ?? sorting;
      const next = typeof updater === "function" ? updater(current) : updater;
      if (serverSorting) serverSorting.onSortingChange(next);
      else setSorting(next);
    },
    manualSorting: !!serverSorting,
    manualPagination: !!pagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: serverSorting ? undefined : getSortedRowModel(),
    getPaginationRowModel: pagination ? undefined : getPaginationRowModel(),
    initialState: { pagination: { pageSize } },
  });

  const rows = table.getRowModel().rows;
  const page = pagination ? pagination.page : table.getState().pagination.pageIndex + 1;
  const size = pagination ? pagination.pageSize : table.getState().pagination.pageSize;
  const total = pagination ? pagination.total : data.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const setPage = (p: number) =>
    pagination ? pagination.onPageChange(p) : table.setPageIndex(p - 1);

  return (
    <div className={cn("rounded-lg border bg-card", className)}>
      <Table>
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
      {total > size && (
        <div className="flex items-center justify-between gap-2 border-t px-4 py-2 text-sm text-muted-foreground">
          <span>
            {formatNumber((page - 1) * size + 1)}–{formatNumber(Math.min(page * size, total))} of{" "}
            {formatNumber(total)}
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setPage(page - 1)}
              disabled={page <= 1}
              aria-label="Previous page"
            >
              <ChevronLeft aria-hidden />
            </Button>
            <span className="tabular-nums">
              {page} / {pages}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setPage(page + 1)}
              disabled={page >= pages}
              aria-label="Next page"
            >
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
