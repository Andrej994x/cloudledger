import Link from "next/link";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** Number tiles of a page: two side by side on a phone, all in one row where there is room. */
export const TILE_GRID = {
  3: "grid gap-3 min-[22rem]:grid-cols-2 sm:grid-cols-3 max-sm:min-[22rem]:[&>*:last-child]:col-span-2",
  4: "grid gap-3 min-[22rem]:grid-cols-2 lg:grid-cols-4",
} as const;

export function StatTile({
  label,
  value,
  hint,
  icon,
  href,
  onOpen,
  tone,
  state,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  href?: string;
  /** Runs when the link is followed, for example to choose the client the number is about. */
  onOpen?: () => void;
  tone?: "default" | "danger" | "warning" | "success";
  /**
   * How far the value can be trusted when it is not complete and current ("Stale"), with its
   * details. It takes the place of the icon and stands outside the link, which may not hold a
   * button.
   */
  state?: ReactNode;
  className?: string;
}) {
  const body = (
    <Card
      className={cn(
        "flex h-full flex-col gap-0.5 px-4 py-3 transition-colors",
        href && "hover:border-primary/40 hover:bg-muted/40",
        className,
      )}
    >
      <div
        className={cn(
          "flex min-h-6 items-start justify-between gap-2 text-sm text-muted-foreground",
          !!state && "pr-24 @max-[14rem]:pt-7 @max-[14rem]:pr-0",
        )}
      >
        <span>{label}</span>
        {icon && !state && (
          <span
            aria-hidden
            className={cn(
              "[&_svg]:size-4",
              tone === "danger" && "text-danger",
              tone === "warning" && "text-warning",
              tone === "success" && "text-success",
            )}
          >
            {icon}
          </span>
        )}
      </div>
      <div className="text-2xl font-semibold tracking-tight wrap-anywhere tabular-nums">
        {value}
      </div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </Card>
  );
  const tile = href ? (
    <Link
      href={href}
      onClick={onOpen}
      className="block h-full rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {body}
    </Link>
  ) : (
    body
  );
  if (!state) return tile;
  return (
    <div className="@container relative">
      {tile}
      {/* Beside the label, or above it in a narrow tile. */}
      <div className="absolute top-2.5 right-3 @max-[14rem]:right-auto @max-[14rem]:left-4">
        {state}
      </div>
    </div>
  );
}
