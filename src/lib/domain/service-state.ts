import type { AccessHealth } from "./access-health";
import { tenantConfirmed } from "./tenant-groups";
import type { CapabilityStatus, Connection, GraphConnection } from "./types";

/**
 * Two separate questions about one Microsoft service of one tenant (owner request 2026-12-26):
 * did Microsoft accept the sign-in (authentication), and what may the application read
 * (authorization). How the synchronization stands is `serviceStatus`, the health of the access
 * is `AccessHealth`. An answer that is not known says so and is never taken from another.
 */
export type Tone = "ok" | "warning" | "danger" | "muted";
export interface StateFact {
  text: string;
  tone: Tone;
}
export interface ServiceFacts {
  signIn: StateFact;
  permissions: StateFact;
}

const fact = (text: string, tone: Tone): StateFact => ({ text, tone });

function signInFact(c: Connection | GraphConnection, health: AccessHealth): StateFact {
  if (c.status === "disabled") return fact("Disconnected, no secret stored", "muted");
  if (health.state === "sign_in_failed") return fact("Failed", "danger");
  if (health.state === "temporary" && c.status === "error")
    return fact("No answer at the last attempt", "warning");
  return tenantConfirmed(c) ? fact("Accepted", "ok") : fact("Not checked yet", "muted");
}

function permissionsFact(c: Connection | GraphConnection, health: AccessHealth): StateFact {
  if (c.status === "disabled") return fact("Not in use", "muted");
  if (health.state === "refused") return fact("Refused: allows changes", "danger");
  if (health.state === "sign_in_failed") return fact("Not known without a sign-in", "muted");
  const answers = Object.values(c.capabilities).filter(
    (s): s is CapabilityStatus => !!s && s.status !== "unknown" && s.status !== "unsupported",
  );
  const refused = answers.filter((s) => s.status === "missing_permission").length;
  const allowed = answers.filter((s) => s.status === "available" || s.status === "partial").length;
  // Refused for some subscriptions, or an incomplete read: it does not show that all is allowed.
  const inPart = answers.filter((s) => s.status === "partial").length;
  // Azure returned no subscription at all: nothing is assigned to the application.
  if (allowed === 0 && (refused > 0 || health.state === "missing_access"))
    return fact("No access", "danger");
  if (refused > 0) return fact(`Partial: ${refused} of ${answers.length} refused`, "warning");
  if (allowed === 0) return fact(answers.length ? "Not known" : "Not checked yet", "muted");
  if (inPart > 0)
    return fact(
      `Confirmed for ${allowed - inPart} of ${answers.length}, ${inPart} only in part`,
      "warning",
    );
  return allowed === answers.length
    ? fact("Confirmed", "ok")
    : fact(`Confirmed for ${allowed} of ${answers.length}`, "ok");
}

export const serviceFacts = (
  c: Connection | GraphConnection,
  health: AccessHealth,
): ServiceFacts => ({ signIn: signInFact(c, health), permissions: permissionsFact(c, health) });
