import { formatExactCurrency } from "@/lib/domain/decimal";
import { SAVINGS_PERIOD_LABEL } from "@/lib/domain/advisor";
import type { Recommendation } from "@/lib/domain/types";

/**
 * Azure Advisor savings estimates of one record, individually (CBD-28a): each value with its
 * currency, the Microsoft field name and "Period not specified by Microsoft". Rounded to two
 * decimals for display; the exact value is in the title and the detail view. Never summed.
 */
export function advisorSavingsValues(
  r: Pick<
    Recommendation,
    "advisorSavingsAmount" | "advisorAnnualSavingsAmount" | "savingsCurrency"
  >,
): { field: "savingsAmount" | "annualSavingsAmount"; exact: string; shown: string }[] {
  if (!r.savingsCurrency) return [];
  const out: { field: "savingsAmount" | "annualSavingsAmount"; exact: string; shown: string }[] =
    [];
  for (const [field, exact] of [
    ["savingsAmount", r.advisorSavingsAmount],
    ["annualSavingsAmount", r.advisorAnnualSavingsAmount],
  ] as const)
    if (exact) out.push({ field, exact, shown: formatExactCurrency(exact, r.savingsCurrency) });
  return out;
}

export function AdvisorSavingsCell({ rec }: { rec: Recommendation }) {
  const values = advisorSavingsValues(rec);
  if (!values.length) return <span className="text-muted-foreground">Not provided</span>;
  return (
    <span className="space-y-0.5">
      {values.map((v) => (
        <span
          key={v.field}
          className="block whitespace-nowrap tabular-nums print:whitespace-normal"
          title={`${v.field}: ${v.exact} ${rec.savingsCurrency} (${SAVINGS_PERIOD_LABEL})`}
        >
          {v.shown}{" "}
          <span className="text-xs text-muted-foreground">
            {v.field} · {SAVINGS_PERIOD_LABEL}
          </span>
        </span>
      ))}
    </span>
  );
}
