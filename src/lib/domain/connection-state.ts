import { CAPABILITIES, type Capability, type CapabilityStatus, type Connection } from "./types";

/**
 * A connection's state from the persisted state of all its capabilities (S-3, CBD-29).
 *
 * Each capability keeps the result of the latest synchronization that read it, so a narrow job
 * (for example an automatic costs retry) must not hide what earlier jobs recorded for the other
 * capabilities. The synchronization writes the connection's status and message with this rule,
 * and the UI derives the message with it, so both always agree.
 */

/** The engine's record for a capability its provider does not offer: not a read problem. */
export const PROVIDER_UNSUPPORTED_MESSAGE = "This provider does not offer this capability.";

export interface CapabilitySummary {
  /** active: every collected capability complete; error: none could be read; else degraded. */
  status: "active" | "degraded" | "error";
  /** For example "1 capability unavailable: costs; 1 capability incomplete: metrics". */
  message: string | null;
  unavailable: Capability[];
  incomplete: Capability[];
  /** Capabilities with a synchronization result. */
  collected: number;
}

const UNAVAILABLE = new Set<CapabilityStatus["status"]>([
  "error",
  "missing_permission",
  "unsupported",
]);

export function capabilitySummary(
  capabilities: Partial<Record<Capability, CapabilityStatus>> | null | undefined,
): CapabilitySummary {
  const unavailable: Capability[] = [];
  const incomplete: Capability[] = [];
  let collected = 0;
  for (const cap of CAPABILITIES) {
    const s = capabilities?.[cap];
    // The connect-time check (G-02) proves access, not collection; "unknown" was never read.
    if (!s || s.source === "connection_check" || s.status === "unknown") continue;
    if (s.status === "unsupported" && s.message === PROVIDER_UNSUPPORTED_MESSAGE) continue;
    collected++;
    if (UNAVAILABLE.has(s.status)) unavailable.push(cap);
    else if (s.status === "partial") incomplete.push(cap);
  }
  const part = (list: Capability[], what: string) =>
    list.length
      ? `${list.length} capabilit${list.length === 1 ? "y" : "ies"} ${what}: ${list.join(", ")}`
      : null;
  const parts = [part(unavailable, "unavailable"), part(incomplete, "incomplete")].filter(
    (p): p is string => p !== null,
  );
  return {
    status:
      collected > 0 && unavailable.length === collected
        ? "error"
        : parts.length
          ? "degraded"
          : "active",
    message: parts.length ? parts.join("; ") : null,
    unavailable,
    incomplete,
    collected,
  };
}

/**
 * The message shown for a connection. An active or degraded connection shows the state of all
 * its capabilities; any other status (pending, error, disabled) carries its own reason, such as
 * an authentication failure or a sync blocker, which is shown as stored.
 */
export function connectionStatusMessage(
  c: Pick<Connection, "status" | "statusMessage" | "capabilities">,
): string | null {
  if (c.status !== "active" && c.status !== "degraded") return c.statusMessage;
  const summary = capabilitySummary(c.capabilities);
  return summary.collected > 0 ? summary.message : c.statusMessage;
}
