import type { CurrencyTotals } from "@/lib/domain/costs";
import { formatCurrency } from "@/lib/domain/format";
import { cn } from "@/lib/utils";

/**
 * Renders amounts per currency. Different currencies are listed separately and never
 * summed or converted.
 */
export function CurrencyAmounts({
  totals,
  compact,
  className,
  empty = "No cost data",
}: {
  totals: CurrencyTotals;
  compact?: boolean;
  className?: string;
  empty?: string;
}) {
  const entries = Object.entries(totals).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  if (entries.length === 0) return <span className="text-muted-foreground">{empty}</span>;
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-x-2 tabular-nums", className)}>
      {entries.map(([currency, amount], i) => (
        <span key={currency} className={cn(i > 0 && "text-[0.8em] text-muted-foreground")}>
          {i > 0 && <span aria-hidden>+ </span>}
          {formatCurrency(amount, currency, { compact })}
        </span>
      ))}
    </span>
  );
}
