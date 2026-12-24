import { describe, expect, it } from "vitest";
import {
  capabilitySummary,
  connectionStatusMessage,
  PROVIDER_UNSUPPORTED_MESSAGE,
  readableSummary,
} from "@/lib/domain/connection-state";
import type { Capability, CapabilityStatus } from "@/lib/domain/types";
import { connection } from "../factories";

/**
 * S-3 (CBD-29 Step A): a connection's status and message come from the persisted state of all
 * its capabilities, never only from the latest job. Lab2 after the costs retry: costs failed,
 * metrics still partial from the full sync, the rest complete.
 */
const T = "2026-12-15T08:58:44.277Z";
const ok: CapabilityStatus = { status: "available", checkedAt: T, lastCompleteAt: T };
const lab2: Partial<Record<Capability, CapabilityStatus>> = {
  inventory: ok,
  resource_health: ok,
  service_health: ok,
  defender: ok,
  secure_score: ok,
  activity: ok,
  advisor: ok,
  costs: { status: "error", message: "Azure is limiting requests", checkedAt: T },
  metrics: { status: "partial", message: "dtu_percent rejected", checkedAt: T },
};

describe("capabilitySummary (S-3)", () => {
  it("keeps an earlier incomplete capability next to the latest failure", () => {
    expect(capabilitySummary(lab2)).toEqual({
      status: "degraded",
      message: "1 capability unavailable: costs; 1 capability incomplete: metrics",
      unavailable: ["costs"],
      incomplete: ["metrics"],
      collected: 9,
    });
  });

  it("is active only when every collected capability is complete", () => {
    expect(capabilitySummary({ ...lab2, costs: ok, metrics: ok })).toMatchObject({
      status: "active",
      message: null,
    });
  });

  it("is an error only when no collected capability could be read", () => {
    const failed: CapabilityStatus = { status: "missing_permission", checkedAt: T };
    expect(capabilitySummary({ inventory: failed, costs: failed })).toMatchObject({
      status: "error",
      message: "2 capabilities unavailable: inventory, costs",
    });
  });

  it("ignores connect-time checks, unread capabilities and what the provider does not offer", () => {
    expect(
      capabilitySummary({
        inventory: ok,
        costs: { status: "error", checkedAt: T, source: "connection_check" },
        metrics: { status: "unknown" },
        activity: { status: "unsupported", message: PROVIDER_UNSUPPORTED_MESSAGE, checkedAt: T },
      }),
    ).toMatchObject({ status: "active", message: null, collected: 1 });
    // Azure's own "not available" answer is a read problem.
    expect(
      capabilitySummary({ inventory: ok, costs: { status: "unsupported", checkedAt: T } }),
    ).toMatchObject({ status: "degraded", unavailable: ["costs"] });
    expect(capabilitySummary({})).toMatchObject({ status: "active", collected: 0 });
  });
});

describe("connectionStatusMessage (S-3)", () => {
  it("replaces a narrower job message with the state of all capabilities", () => {
    const c = connection({
      status: "degraded",
      statusMessage: "1 capability unavailable: costs",
      capabilities: lab2,
    });
    expect(connectionStatusMessage(c)).toBe("Unavailable: costs; partly read: metrics");
  });

  // C7.3: names a person can read; a text of another shape is never rewritten.
  it("replaces internal capability names in a stored summary and nothing else", () => {
    expect(readableSummary("2 capabilities unavailable: costs, cost_forecast")).toBe(
      "Unavailable: costs and cost forecast",
    );
    const auth = "The client secret has expired";
    expect(readableSummary(auth)).toBe(auth);
  });

  it("keeps the stored reason of an error, pending or never-collected connection", () => {
    const auth = "The client secret has expired";
    expect(
      connectionStatusMessage(
        connection({ status: "error", statusMessage: auth, capabilities: lab2 }),
      ),
    ).toBe(auth);
    expect(
      connectionStatusMessage(connection({ status: "pending", statusMessage: "Consent granted" })),
    ).toBe("Consent granted");
    expect(
      connectionStatusMessage(
        connection({ status: "active", statusMessage: null, capabilities: {} }),
      ),
    ).toBeNull();
  });
});
