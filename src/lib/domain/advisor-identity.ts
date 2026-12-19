import { createHash } from "node:crypto";

/**
 * Identity of an Azure Advisor recommendation (CX-R2-04, V1 product contract): its Advisor id,
 * lower-cased, valid only under the subscription it was read from. The same rules are in SQL
 * (`private.advisor_identity_key`, migration 20261223000200).
 */

const ADVISOR_ID =
  /^\/subscriptions\/([^/]+)(?:\/.*)?\/providers\/microsoft\.advisor\/recommendations\/[^/]+$/;

/** The canonical identity, or null when the id is not an Advisor id of this subscription. */
export function advisorIdentity(id: string, subscriptionExternalId: string): string | null {
  const lower = id.toLowerCase();
  const m = ADVISOR_ID.exec(lower);
  return m && m[1] === subscriptionExternalId.toLowerCase() ? lower : null;
}

/** Record key: `advisor:<identity>` up to 300 characters, otherwise a SHA-256 of the identity. */
export function advisorIdentityKey(identity: string): string {
  const lower = identity.toLowerCase();
  const key = `advisor:${lower}`;
  return [...key].length <= 300
    ? key
    : `advisor:sha256:${createHash("sha256").update(lower, "utf8").digest("hex")}`;
}
