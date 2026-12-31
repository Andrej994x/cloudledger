"use client";

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

/** The page as a number that can be typed; a number past the end opens the last page. */
function PageField({
  page,
  pages,
  label,
  onPage,
}: {
  page: number;
  pages: number;
  label: string;
  onPage: (page: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const leave = (move: boolean) => {
    const n = typed ? Number(typed) : NaN;
    setTyped(null);
    if (move && n >= 1) {
      const next = Math.min(n, pages);
      if (next !== page) onPage(next);
    }
  };
  return (
    <span className="flex items-center gap-1.5 px-1 whitespace-nowrap tabular-nums">
      <Input
        aria-label={`Page of ${label}, 1 to ${pages}`}
        inputMode="numeric"
        autoComplete="off"
        value={typed ?? String(page)}
        // On focus for the keyboard, on click because the press itself places the cursor after it.
        onFocus={(e) => e.target.select()}
        onClick={(e) => typed === null && e.currentTarget.select()}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 7))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            leave(true);
          } else if (e.key === "Escape" && typed !== null) {
            e.stopPropagation();
            leave(false);
          }
        }}
        // Leaving the field is not a request for another page.
        onBlur={() => leave(false)}
        className="h-8 px-1 text-center"
        style={{ width: `${String(pages).length + 3}ch` }}
      />
      / {formatNumber(pages)}
    </span>
  );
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
                {/* With three pages the buttons reach every one of them. */}
                {pages > 3 ? (
                  <PageField page={page} pages={pages} label={label} onPage={go} />
                ) : (
                  <span className="px-1.5 whitespace-nowrap tabular-nums">
                    {page} / {pages}
                  </span>
                )}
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
