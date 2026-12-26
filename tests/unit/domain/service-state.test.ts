import { describe, expect, it } from "vitest";
import { azureSourcesHealth, type AccessHealth } from "@/lib/domain/access-health";
import { serviceFacts } from "@/lib/domain/service-state";
import type { CapabilityStatus, Connection, ConnectionSyncState } from "@/lib/domain/types";

/** Sign-in, permissions and synchronization are three questions; none answers for another. */
const now = new Date("2026-12-26T12:00:00Z");
const healthy = azureSourcesHealth({ inventory: { status: "available" } }, 1);
const health = (state: AccessHealth["state"]): AccessHealth => ({ ...healthy, state });
const caps = (...states: CapabilityStatus["status"][]) =>
  Object.fromEntries(
    states.map((status, i) => [`k${i}`, { status }]),
  ) as Connection["capabilities"];
const conn = (o: Partial<Connection> = {}) =>
  ({
    id: "c",
    clientId: "client",
    provider: "azure",
    authMethod: "service_principal",
    status: "active",
    isSynthetic: false,
    externalTenantId: "00000000-0000-4000-8000-0000000000a1",
    lastValidatedAt: null,
    lastSyncAt: null,
    lastSuccessfulSyncAt: null,
    capabilities: caps("available", "available"),
    ...o,
  }) as Connection;
const state = (lastFinished: object | null = null): ConnectionSyncState =>
  ({ connectionId: "c", active: [], lastFinished, capabilities: {} }) as never;
const finished = (o: object) => state({ finishedAt: "2026-12-26T11:00:00Z", kind: "full", ...o });
const facts = (
  c: Partial<Connection> = {},
  h: AccessHealth = healthy,
  s: Partial<Parameters<typeof serviceFacts>[2]> = {},
) => {
  const f = serviceFacts(conn(c), h, { state: state(), job: undefined, ...s }, now);
  return [f.signIn.text, f.permissions.text, f.sync.text];
};

describe("the state of one service", () => {
  it("a connection nobody checked claims nothing", () => {
    expect(facts({ status: "pending", capabilities: {} }, health("unknown" as never))).toEqual([
      "Not checked yet",
      "Not checked yet",
      "Never synchronized",
    ]);
  });

  it("a failed synchronization says nothing against the sign-in or the permissions", () => {
    expect(facts({}, healthy, { state: finished({ status: "failed" }) })).toEqual([
      "Accepted",
      "Confirmed",
      "Failed, 1 hour ago",
    ]);
  });

  it("a refused sign-in leaves the permissions unknown, not refused", () => {
    expect(facts({}, health("sign_in_failed")).slice(0, 2)).toEqual([
      "Failed",
      "Not known without a sign-in",
    ]);
  });

  it("no access, partial access and no answer are different", () => {
    const p = (...s: CapabilityStatus["status"][]) => facts({ capabilities: caps(...s) })[1];
    expect(p("missing_permission", "missing_permission")).toBe("No access");
    expect(p("available", "missing_permission", "unknown")).toBe("Partial: 1 of 2 refused");
    expect(p("available", "error")).toBe("Confirmed for 1 of 2");
    // An answer for some of the subscriptions does not confirm the source.
    expect(p("partial", "partial")).toBe("Confirmed for 0 of 2, 2 only in part");
    expect(p("available", "partial")).toBe("Confirmed for 1 of 2, 1 only in part");
    expect(p("error", "error")).toBe("Not known");
    expect(p("unknown")).toBe("Not checked yet");
  });

  it("jobs that could not be loaded are unknown, not absent", () => {
    expect(facts({}, healthy, { state: undefined })[2]).toBe("Unknown");
  });

  it("a read of the list is not a synchronization of data", () => {
    expect(
      facts({}, healthy, { state: finished({ status: "succeeded", kind: "validate" }) })[2],
    ).toBe("Only the list of subscriptions was read, 1 hour ago");
    expect(facts({}, healthy, { state: finished({ status: "succeeded" }) })[2]).toBe(
      "Succeeded, 1 hour ago",
    );
    expect(facts({}, healthy, { waitsForChoice: true })[2]).toBe(
      "Waits for the choice of subscriptions",
    );
  });

  it("a disconnected one is disconnected, whatever it answered before", () => {
    expect(facts({ status: "disabled" }).slice(0, 2)).toEqual([
      "Disconnected, no secret stored",
      "Not in use",
    ]);
  });
});
