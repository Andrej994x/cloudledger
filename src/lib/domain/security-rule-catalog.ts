import { SECURITY_RULES, type SecurityRule } from "./security-rules";

/**
 * Renders `docs/SECURITY_RULES.md` from the rule definitions (F-08), so the documented
 * source, evidence, applicability, exceptions, severity rationale and verification date can
 * never drift from what the evaluator does. `tests/unit/domain/security-rule-catalog.test.ts`
 * fails when the file is stale; regenerate with `UPDATE_RULE_CATALOG=1 pnpm test`.
 */

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "informational"] as const;

function section(r: SecurityRule): string {
  const lines = [
    `## \`${r.id}\` — ${r.title}`,
    "",
    `- **Severity:** ${r.severity}. ${r.severityRationale}`,
    `- **Resource types:** ${r.appliesTo.map((t) => `\`${t}\``).join(", ")}`,
    `- **Checks:** ${r.description}`,
    `- **Risk:** ${r.risk}`,
    `- **Evidence and verdicts:** ${r.evidence}`,
    `- **Applicability:** ${r.applicability}`,
    `- **Exceptions:** ${r.exceptions}`,
    `- **Remediation:** ${r.remediation}`,
    `- **Sources (Microsoft, verified ${r.verifiedOn}):**`,
    ...r.sources.map((s) => `  - [${s.title}](${s.url})`),
    "",
  ];
  return lines.join("\n");
}

export function renderRuleCatalog(rules: readonly SecurityRule[] = SECURITY_RULES): string {
  const sorted = [...rules].sort((a, b) => a.id.localeCompare(b.id));
  const counts = SEVERITY_ORDER.map((s) => [s, rules.filter((r) => r.severity === s).length])
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`)
    .join(", ");
  return [
    "# CloudLedger security rule catalog",
    "",
    "<!-- Generated from src/lib/domain/security-rules.ts by src/lib/domain/security-rule-catalog.ts. Do not edit by hand. -->",
    "",
    `${rules.length} CloudLedger-defined configuration checks (${counts}). They are CloudLedger's own`,
    "checks, based on Microsoft documentation; they are not Microsoft Defender for Cloud",
    "recommendations and their results are not Microsoft Secure Score. Defender and Advisor",
    "findings are shown separately with their provider as the source.",
    "",
    "Every check produces one of four results: **pass**, **fail**, **unknown** or **not",
    "applicable**. Unknown means the evidence was not returned, could not be read, or is a value",
    "the rule does not recognize; it never creates, reopens or resolves a finding, and it is",
    "excluded from the posture score and reported as coverage. A missing value produces a",
    "verdict only where Microsoft documents what absence means and the resource document is",
    "complete. Evidence that Resource Graph does not return is collected with read-only GET",
    "requests before the rules run (see `src/lib/cloud/providers/azure/security-evidence.ts`).",
    "",
    ...sorted.map(section),
  ].join("\n");
}
