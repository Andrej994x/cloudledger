import { describe, expect, it } from "vitest";
import { azureSourcesHealth, type AccessHealth } from "@/lib/domain/access-health";
import { serviceFacts } from "@/lib/domain/service-state";
import type { CapabilityStatus, Connection } from "@/lib/domain/types";

/** Sign-in and permissions are two questions; neither answers for the other one. */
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
const facts = (c: Partial<Connection> = {}, h: AccessHealth = healthy) => {
  const f = serviceFacts(conn(c), h);
  return [f.signIn.text, f.permissions.text];
};

describe("the state of one service", () => {
  it("a connection nobody checked claims nothing", () => {
    expect(facts({ status: "pending", capabilities: {} }, health("unknown" as never))).toEqual([
      "Not checked yet",
      "Not checked yet",
    ]);
  });

  it("a failed synchronization says nothing against the sign-in or the permissions", () => {
    expect(facts({ status: "degraded" })).toEqual(["Accepted", "Confirmed"]);
  });

  it("a refused sign-in leaves the permissions unknown, not refused", () => {
    expect(facts({}, health("sign_in_failed"))).toEqual(["Failed", "Not known without a sign-in"]);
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

  it("a disconnected one is disconnected, whatever it answered before", () => {
    expect(facts({ status: "disabled" })).toEqual(["Disconnected, no secret stored", "Not in use"]);
  });
});
