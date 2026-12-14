import { NOT_RETURNED_KEY } from "@/lib/domain/not-returned";

/**
 * Sources of a stored recommendation (CX-R3-03). One item can carry Azure Advisor's
 * observation, CloudLedger's own rule, or both when they describe the same concern on the same
 * resource (`dedupeRecommendations`). Each source has its own lifecycle: CloudLedger retires its
 * part only on its own current evaluation; Advisor's part is closed only by a state Advisor
 * reports (F-185), never by absence (CBD-22). So an item's sources, not its rule id (which is
 * the first source's), decide which lifecycle applies.
 */
export type RecommendationSource = "advisor" | "cloudledger";

const SOURCES: readonly RecommendationSource[] = ["advisor", "cloudledger"];

interface Stored {
  rule_id: string;
  sources: readonly string[] | null;
}

/** The source whose evidence is stored unprefixed: the one the rule id belongs to. */
function primaryOf(ruleId: string): RecommendationSource {
  return ruleId.startsWith("advisor.") ? "advisor" : "cloudledger";
}

/** Whether a stored item carries this source. A row without sources falls back to its rule. */
export function hasSource(r: Stored, source: RecommendationSource): boolean {
  const list = (r.sources ?? []).filter((s) => (SOURCES as readonly string[]).includes(s));
  return list.length > 0 ? list.includes(source) : primaryOf(r.rule_id) === source;
}

type Evidence = Record<string, unknown>;

const asObject = (v: unknown): Evidence =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Evidence) : {};

/** Keys that describe the item as a whole, not one source's observation. */
const ITEM_KEYS = new Set([NOT_RETURNED_KEY, "savingsSource"]);

/**
 * Each source's evidence in an item's evidence. The rule's source is stored unprefixed; the
 * other is prefixed with its name (`dedupeRecommendations`: `advisor.impact`).
 */
export function evidenceBySource(
  evidence: unknown,
  ruleId: string,
): Partial<Record<RecommendationSource, Evidence>> {
  const primary = primaryOf(ruleId);
  const out: Partial<Record<RecommendationSource, Evidence>> = {};
  for (const [k, v] of Object.entries(asObject(evidence))) {
    if (ITEM_KEYS.has(k)) continue;
    const other = SOURCES.find((s) => s !== primary && k.startsWith(`${s}.`));
    const source = other ?? primary;
    const key = other ? k.slice(other.length + 1) : k;
    (out[source] ??= {})[key] = v;
  }
  return out;
}

/** The evidence of an item with this rule id, from each source's evidence. */
export function composeEvidence(
  parts: Partial<Record<RecommendationSource, Evidence>>,
  ruleId: string,
  item: Evidence = {},
): Evidence {
  const primary = primaryOf(ruleId);
  const out: Evidence = { ...parts[primary] };
  for (const s of SOURCES) {
    if (s === primary) continue;
    for (const [k, v] of Object.entries(parts[s] ?? {})) out[`${s}.${k}`] = v;
  }
  for (const [k, v] of Object.entries(item)) if (v !== undefined) out[k] = v;
  return out;
}

/** The item-level keys of an evidence object (savings source, "not returned since"). */
export function itemEvidence(evidence: unknown): Evidence {
  const e = asObject(evidence);
  return Object.fromEntries(Object.entries(e).filter(([k]) => ITEM_KEYS.has(k)));
}
