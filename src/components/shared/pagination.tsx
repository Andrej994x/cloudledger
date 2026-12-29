"use client";

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatNumber } from "@/lib/domain/format";
import { PAGE_SIZES, pageCount } from "@/lib/use-page";
import { cn } from "@/lib/utils";

export interface Pagination {
  page: number;
  pageSize: number;
  /** All records of the list, not only the ones on the page. */
  total: number;
  onPageChange: (page: number) => void;
  /** Without it the number of rows is fixed. */
  onPageSizeChange?: (size: number) => void;
}

/**
 * A list with pages: the results, and under them which of them are shown, how many there are,
 * rows per page and the page. Another page starts at its first record: the view moves there and
 * the focus with it, instead of staying at the bottom of the list.
 */
export function PagedResults({
  pagination: p,
  busy = false,
  label = "Results",
  children,
  className,
  footerClassName,
}: {
  pagination: Pagination;
  /** The records of the page are being read; the ones on screen belong to the page before. */
  busy?: boolean;
  label?: string;
  children: ReactNode;
  className?: string;
  footerClassName?: string;
}) {
  const start = useRef<HTMLDivElement>(null);
  const pages = pageCount(p.total, p.pageSize);
  const { page, total, onPageChange } = p;
  // Records can disappear while a later page is open: the last page that exists is shown.
  useEffect(() => {
    if (!busy && total > 0 && page > pages) onPageChange(pages);
  }, [busy, total, page, pages, onPageChange]);
  const toStart = () => {
    start.current?.focus({ preventScroll: true });
    // 72 px: the first row would otherwise be under the top bar.
    if ((start.current?.getBoundingClientRect().top ?? 72) < 72)
      start.current?.scrollIntoView({ block: "start" });
  };
  const go = (next: number) => {
    onPageChange(next);
    toStart();
  };
  const first = (page - 1) * p.pageSize + 1;
  const last = Math.min(page * p.pageSize, total);
  // As long as a smaller page would divide the list, the choice of rows stays.
  const footer = total > (p.onPageSizeChange ? PAGE_SIZES[0] : p.pageSize);
  const step = (to: number, name: string, Icon: typeof ChevronLeft, disabled: boolean) => (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={() => go(to)}
      disabled={disabled}
      aria-label={name}
    >
      <Icon aria-hidden />
    </Button>
  );
  return (
    <div
      ref={start}
      tabIndex={-1}
      role="group"
      aria-label={pages > 1 ? `${label}, page ${page} of ${pages}` : label}
      aria-busy={busy || undefined}
      className={cn("focus:outline-none", className)}
    >
      <div className={cn("transition-opacity", busy && "opacity-50")}>{children}</div>
      {footer && (
        <div
          data-testid="pagination"
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-2 text-sm text-muted-foreground print:hidden",
            footerClassName,
          )}
        >
          <span role="status" className="tabular-nums">
            {formatNumber(first)}–{formatNumber(last)} of {formatNumber(total)}
          </span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {p.onPageSizeChange && (
              <div className="flex items-center gap-1.5">
                <span aria-hidden className="max-sm:hidden">
                  Rows
                </span>
                <Select
                  value={String(p.pageSize)}
                  onValueChange={(v) => {
                    p.onPageSizeChange!(Number(v));
                    toStart();
                  }}
                >
                  <SelectTrigger size="sm" className="w-18" aria-label="Rows per page">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_SIZES.map((s) => (
                      <SelectItem key={s} value={String(s)}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {pages > 1 && (
              <div className="flex items-center">
                {step(1, "First page", ChevronsLeft, page <= 1)}
                {step(page - 1, "Previous page", ChevronLeft, page <= 1)}
                <span className="px-1.5 whitespace-nowrap tabular-nums">
                  {formatNumber(page)} / {formatNumber(pages)}
                </span>
                {step(page + 1, "Next page", ChevronRight, page >= pages)}
                {step(pages, "Last page", ChevronsRight, page >= pages)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
