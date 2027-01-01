/**
 * The words for a value Microsoft returns as one technical token, such as `NonCompliant` or
 * `PlannedMaintenance`. Only the writing changes: the token is split into its words, and the few
 * of which that would read wrongly have their own line here. A value that is not such a token
 * stays exactly as returned. The original stays in the tooltip, the export and, for a keyboard or a
 * finger, under "Technical details" or in the explanation of the section (PC-2).
 */
const OWN_WORDS: Record<string, string> = {
  NonCompliant: "Non-compliant",
  CanNotDelete: "Cannot delete",
  ReadOnly: "Read-only",
  DoNotEnforce: "Not enforced",
  IRPending: "Initial backup pending",
  InGuestPatch: "In-guest patch",
  OSImage: "OS image",
  Arm: "Azure Resource Manager",
  Api: "APIs",
  CosmosDbs: "Cosmos DB",
};

const SHORT_FORMS: Record<string, string> = { sql: "SQL", vm: "VM", os: "OS", api: "API" };

/** `PlannedMaintenance`, `updateRollup`: two or more words written as one. */
const JOINED = /^[A-Za-z][a-z]+(?:[A-Z][a-z]+)+$/;

export function microsoftWords(value: string): string {
  if (Object.hasOwn(OWN_WORDS, value)) return OWN_WORDS[value];
  if (!JOINED.test(value)) return value;
  const words = value
    .split(/(?=[A-Z])/)
    .map((w) => w.toLowerCase())
    .map((w) => SHORT_FORMS[w] ?? w)
    .join(" ");
  return words[0].toUpperCase() + words.slice(1);
}

/** Words and Microsoft's own value of each that is written differently, once and in order. */
export function originalValues(
  values: readonly unknown[],
  /** Words that one section uses for a value and no other does, such as "Enforced" for `Default`. */
  own: Readonly<Record<string, string>> = {},
): { words: string; original: string }[] {
  const wordsOf = (v: string) => (Object.hasOwn(own, v) ? own[v] : microsoftWords(v));
  return [...new Set(values.filter((v): v is string => typeof v === "string"))]
    .map((original) => ({ words: wordsOf(original), original }))
    .filter((v) => v.words !== v.original)
    .sort((a, b) => a.words.localeCompare(b.words));
}

/** The tooltip with Microsoft's own value, where the words differ from it. */
export function microsoftOriginal(value: string | null | undefined): string | undefined {
  return value && microsoftWords(value) !== value ? `Microsoft's value: ${value}` : undefined;
}
