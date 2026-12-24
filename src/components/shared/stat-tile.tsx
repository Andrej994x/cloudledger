import Link from "next/link";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function StatTile({
  label,
  value,
  hint,
  icon,
  href,
  tone,
  details,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  href?: string;
  tone?: "default" | "danger" | "warning" | "success";
  /** "View details" of the hint. It stands outside the link, which may not hold a button. */
  details?: ReactNode;
  className?: string;
}) {
  const body = (
    <Card
      className={cn(
        "flex h-full flex-col gap-1 p-4 transition-colors",
        href && "hover:border-primary/40 hover:bg-muted/40",
        details && "pb-11",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2 text-sm text-muted-foreground">
        <span>{label}</span>
        {icon && (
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
      className={cn(
        "block rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        details && "h-full",
      )}
    >
      {body}
    </Link>
  ) : (
    body
  );
  if (!details) return tile;
  return (
    <div className="relative">
      {tile}
      <div className="absolute bottom-3 left-4">{details}</div>
    </div>
  );
}
