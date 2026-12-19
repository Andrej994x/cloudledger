/**
 * "Not returned since" (F-12, CBD-22). When a provider stops returning a Defender for Cloud
 * assessment or an Azure Advisor recommendation, that is not evidence that it was resolved:
 * Resource Graph omits what the caller may not read, without saying so. The item is kept as it
 * is and this marker, stored in its evidence, records when the provider first stopped returning
 * it. The marker is removed when the provider returns the item again.
 */
export const NOT_RETURNED_KEY = "notReturnedSince";

type Evidence = Record<string, unknown>;

function asObject(evidence: unknown): Evidence {
  return evidence && typeof evidence === "object" && !Array.isArray(evidence)
    ? (evidence as Evidence)
    : {};
}

/** When the provider first stopped returning the item, or null while it is returned. */
export function notReturnedSince(evidence: unknown): string | null {
  const v = asObject(evidence)[NOT_RETURNED_KEY];
  return typeof v === "string" ? v : null;
}

export function withNotReturned(evidence: unknown, since: string): Evidence {
  return { ...asObject(evidence), [NOT_RETURNED_KEY]: since };
}

export function withoutNotReturned(evidence: unknown): Evidence {
  const { [NOT_RETURNED_KEY]: _drop, ...rest } = asObject(evidence);
  return rest;
}
