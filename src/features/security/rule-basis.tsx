import { ExternalLink } from "lucide-react";
import { formatDate } from "@/lib/domain/format";
import { ruleById } from "@/lib/domain/security-rules";

/**
 * Why a CloudLedger check says what it says (F-08): the Microsoft documentation it is based
 * on, when that was last verified, and the documented exceptions.
 */
export function RuleBasis({ ruleId }: { ruleId: string | null }) {
  const rule = ruleId ? ruleById(ruleId) : undefined;
  if (!rule) return null;
  return (
    <section aria-labelledby="rule-basis-heading">
      <h3 id="rule-basis-heading" className="text-sm font-semibold">
        Basis for this check
      </h3>
      <p className="mt-1 text-xs text-muted-foreground">
        A CloudLedger-defined check based on Microsoft documentation (verified{" "}
        {formatDate(rule.verifiedOn)}). It is not a Microsoft Defender for Cloud recommendation.
      </p>
      <ul className="mt-2 space-y-1 text-sm">
        {rule.sources.map((s) => (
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
      <p className="mt-2 text-sm">
        <span className="font-medium">When this may be acceptable: </span>
        {rule.exceptions}
      </p>
    </section>
  );
}
