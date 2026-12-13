import { ExternalLink } from "lucide-react";
import { formatDate } from "@/lib/domain/format";
import { recommendationBasis } from "@/lib/domain/recommendation-basis";

/**
 * Why a recommendation says what it says (F-08, CX-VREM4-04): the Microsoft documentation and
 * when it was verified, or that the item is organization policy, provider-supplied content or
 * a CloudLedger notice to which no Microsoft recommendation applies.
 */
export function RecommendationBasisSection({
  rec,
}: {
  rec: { ruleId: string; sources: readonly string[] };
}) {
  const bases = recommendationBasis(rec);
  if (bases.length === 0) return null;
  return (
    <section aria-labelledby="recommendation-basis-heading">
      <h3 id="recommendation-basis-heading" className="text-sm font-semibold">
        Basis for this recommendation
      </h3>
      {bases.map((b) => (
        <div key={b.kind} className="mt-1 space-y-1 text-sm">
          <p>{b.statement}</p>
          {b.sources.length > 0 && (
            <ul className="space-y-1">
              {b.sources.map((s) => (
                <li key={s.url}>
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline"
                  >
                    {s.title}
                    <ExternalLink aria-hidden className="size-3" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {b.verifiedOn && (
            <p className="text-xs text-muted-foreground">
              Source verified {formatDate(b.verifiedOn)}.
            </p>
          )}
          {b.differences && (
            <p className="text-xs text-muted-foreground">
              <span className="font-medium">How CloudLedger differs: </span>
              {b.differences}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}
