"use client";

import * as React from "react";
import { useSidewaysScroll } from "@/lib/use-sideways-scroll";
import { cn } from "@/lib/utils";

/**
 * Lets a wide table scroll inside its own box, so it never widens the page. A shaded edge
 * shows that more columns follow, and the box takes keyboard focus while it scrolls. On paper
 * nothing scrolls, so nothing is cut.
 */
export function TableScroll({
  className,
  stickyHeader = false,
  children,
}: {
  className?: string;
  /**
   * The column names stay under the top bar while a long list passes. Only while the whole table
   * fits: a box that scrolls sideways would keep them inside itself.
   */
  stickyHeader?: boolean;
  children: React.ReactNode;
}) {
  const { ref, start, end, scrollable } = useSidewaysScroll<HTMLDivElement>();
  const edge =
    "pointer-events-none absolute inset-y-0 w-5 from-foreground/12 to-transparent print:hidden";
  const pinned = stickyHeader && !scrollable;
  return (
    <div className={cn("@container relative w-full min-w-0", className)}>
      <div
        ref={ref}
        data-slot="table-container"
        data-pinned={pinned || undefined}
        tabIndex={scrollable ? 0 : undefined}
        role={scrollable ? "group" : undefined}
        aria-label={scrollable ? "Table, scrolls sideways" : undefined}
        className={cn(
          "group/table relative w-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring print:overflow-visible",
          pinned ? "overflow-x-clip" : "overflow-x-auto",
        )}
      >
        {children}
      </div>
      {start && <div aria-hidden className={cn(edge, "left-0 bg-gradient-to-r")} />}
      {end && <div aria-hidden className={cn(edge, "right-0 bg-gradient-to-l")} />}
    </div>
  );
}

export function Table({
  className,
  stickyHeader,
  ...props
}: React.ComponentProps<"table"> & { stickyHeader?: boolean }) {
  return (
    <TableScroll stickyHeader={stickyHeader}>
      <table className={cn("w-full caption-bottom text-sm", className)} {...props} />
    </TableScroll>
  );
}

export function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      className={cn(
        // 56 px: the top bar. In a dialog the box itself scrolls, so there it is 0.
        "group-data-pinned/table:sticky group-data-pinned/table:top-(--sticky-top,3.5rem) group-data-pinned/table:z-10 group-data-pinned/table:bg-card group-data-pinned/table:shadow-[inset_0_-1px_0_var(--border)] print:!static [&_tr]:border-b",
        className,
      )}
      {...props}
    />
  );
}

export function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      className={cn(
        "border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted",
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      className={cn(
        "h-9 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground first:pl-5 last:pr-5",
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td className={cn("px-3 py-2.5 align-middle first:pl-5 last:pr-5", className)} {...props} />
  );
}
