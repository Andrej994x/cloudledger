import { formatDate, formatNumber, formatPercent } from "@/lib/domain/format";
import type { PostureView } from "./insights";

/**
 * How a posture score was produced (F-103), shown wherever the score is: what it is, how it
 * is computed, what it covers and when. The score alone is never presented as a complete or
 * Microsoft-defined measure.
 */

export const POSTURE_METHOD =
  "CloudLedger posture score — not Microsoft Secure Score. Severity-weighted share of passing " +
  "CloudLedger checks (critical 10, high 6, medium 3, low 1); unknown and not-applicable " +
  "checks are excluded.";

/**
 * Posture is evaluated per connection from rule statistics, not stored per resource, so it
 * cannot be computed for a subscription, project or environment scope (G-01). Never shown as a
 * client's score relabelled as the refined scope's.
 */
export const POSTURE_REFINED =
  "Not computed for a subscription, project or environment scope: the score is evaluated per connection. Select the client scope to see it.";

/** Short label for tiles: what the number is. */
export const POSTURE_SHORT = "CloudLedger checks, not Microsoft Secure Score";

const plural = (n: number, one: string, many = `${one}s`) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

/** Coverage facts, in order of importance; empty when there is no posture at all. */
export function postureCoverageParts(p: PostureView): string[] {
  const parts: string[] = [];
  const applicable = p.assessed + p.unknown;
  if (applicable > 0)
    parts.push(
      `${formatNumber(p.assessed)} of ${plural(applicable, "applicable check")} assessed${
        p.coverage != null ? ` (${formatPercent(p.coverage)})` : ""
      }`,
    );
  if (p.unknown > 0) parts.push(`${formatNumber(p.unknown)} unknown (evidence unavailable)`);
  if (p.notApplicable > 0) parts.push(`${formatNumber(p.notApplicable)} not applicable`);
  if (p.acceptedCounted > 0)
    parts.push(`${plural(p.acceptedCounted, "accepted finding")} counted as passing`);
  if (p.missingConnections > 0)
    parts.push(`${plural(p.missingConnections, "connection")} not assessed yet`);
  if (p.asOf) parts.push(`as of ${formatDate(p.asOf, { time: true })}`);
  return parts;
}

/** Full provenance sentence for pages and reports. */
export function postureProvenance(p: PostureView | null | undefined): string {
  if (!p) return POSTURE_METHOD;
  const parts = postureCoverageParts(p);
  if (p.score == null)
    return `${POSTURE_METHOD} Not assessed: no check produced a pass or fail result${
      parts.length ? ` (${parts.join(" · ")})` : ""
    }.`;
  return `${POSTURE_METHOD} ${parts.join(" · ")}.`;
}
