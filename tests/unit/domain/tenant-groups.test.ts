import { describe, expect, it } from "vitest";
import type { FoundDirectory } from "@/lib/domain/customer-directories";
import {
  groupByTenant,
  isBillingLink,
  elsewhereText,
  readElsewhere,
  subscriptionsByTenant,
  subscriptionTenant,
  tenantConfirmed,
  tenantName,
} from "@/lib/domain/tenant-groups";
import type { Connection, GraphConnection, Subscription } from "@/lib/domain/types";

/** Client → tenant → Azure and Microsoft Graph: by the client and the confirmed tenant ID only. */
const T1 = "00000000-0000-4000-8000-0000000000a1";
const T2 = "00000000-0000-4000-8000-0000000000a2";
const base = {
  clientId: "c1",
  displayName: "Contoso",
  authMethod: "service_principal",
  status: "active",
  isSynthetic: false,
  externalTenantId: T1,
  externalTenantName: null,
  lastValidatedAt: null,
  lastSuccessfulSyncAt: null,
  capabilities: {},
};
const synced = { lastSuccessfulSyncAt: "2026-12-25T10:00:00Z" };
const azure = (id: string, o: Partial<Connection> = {}) =>
  ({ ...base, ...synced, id, provider: "azure", ...o }) as Connection;
const graph = (id: string, o: Partial<GraphConnection> = {}) =>
  ({ ...base, ...synced, id, provider: "microsoft_graph", ...o }) as GraphConnection;
const found = (o: Partial<FoundDirectory> = {}): FoundDirectory => ({
  clientId: "c1",
  tenantId: T2,
  name: "shoppers.example",
  kind: "external_id",
  resourceId: "r1",
  lastSeenAt: "2026-12-25T10:00:00Z",
  missingSince: null,
  ...o,
});
const sub = (id: string, o: Partial<Subscription> = {}) =>
  ({
    id,
    clientId: "c1",
    connectionId: "a",
    externalId: `EXT-${id}`,
    displayName: id,
    tenantId: T1,
    isSelected: true,
    ...o,
  }) as Subscription;

describe("whether the tenant of a connection is confirmed", () => {
  it("a tenant ID that was only typed in is not", () => {
    const typed = { lastSuccessfulSyncAt: null };
    expect(tenantConfirmed(azure("a", typed))).toBe(false);
    expect(
      tenantConfirmed(
        azure("a", { ...typed, status: "error", capabilities: { inventory: { status: "error" } } }),
      ),
    ).toBe(false);
    expect(
      tenantConfirmed(azure("a", { ...typed, capabilities: { inventory: { status: "unknown" } } })),
    ).toBe(false);
  });

  it.each([
    ["a synchronization", synced],
    ["a check", { lastValidatedAt: "2026-12-25T10:00:00Z" }],
    ["an administrator's consent", { authMethod: "multi_tenant_consent" as const }],
    [
      "a refusal, which only follows an accepted sign-in",
      { capabilities: { inventory: { status: "missing_permission" as const } } },
    ],
  ])("%s confirms it", (_, o) => {
    expect(tenantConfirmed(azure("a", { lastSuccessfulSyncAt: null, ...o }))).toBe(true);
  });

  it("something that is not a tenant ID never is", () => {
    expect(tenantConfirmed(azure("a", { externalTenantId: "contoso.example" }))).toBe(false);
    expect(tenantConfirmed(azure("a", { externalTenantId: null }))).toBe(false);
  });
});

describe("groups", () => {
  it("one client, two directories and a subscription that pays for the second one", () => {
    const [client] = groupByTenant([azure("a")], [graph("g1")], [found()]);
    expect(client!.tenants.map((t) => t.tenantId)).toEqual([T1, T2]);
    const [own, customer] = client!.tenants;
    expect(own).toMatchObject({ azure: [{ id: "a" }], graph: [{ id: "g1" }], detected: null });
    // Found is not connected, and the subscription stays with its own tenant.
    expect(customer).toMatchObject({ azure: [], graph: [], detected: { kind: "external_id" } });
    expect(isBillingLink(customer!.detected!.kind)).toBe(true);
  });

  it("the same ID in other letters is one tenant; a connected directory is no longer only found", () => {
    const [client] = groupByTenant(
      [azure("a", { externalTenantId: T1.toUpperCase() })],
      [graph("g1"), graph("g2", { externalTenantId: T2 })],
      [found()],
    );
    expect(client!.tenants).toHaveLength(2);
    expect(client!.tenants[1]).toMatchObject({ graph: [{ id: "g2" }], detected: null });
  });

  it("the same name and domain do not make one tenant", () => {
    const same = { displayName: "Contoso", externalTenantName: "Contoso" };
    const [client] = groupByTenant(
      [azure("a", same)],
      [graph("g", { ...same, externalTenantId: T2 })],
      [],
    );
    expect(client!.tenants.map((t) => [t.azure.length, t.graph.length])).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("the same tenant of two clients stays apart, also a found one", () => {
    const groups = groupByTenant(
      [azure("a"), azure("b", { clientId: "c2" })],
      [],
      [found({ clientId: "c2" })],
    );
    expect(groups.map((g) => [g.clientId, g.tenants.length])).toEqual([
      ["c1", 1],
      ["c2", 2],
    ]);
    expect(groups[0]!.tenants[0]!.azure.map((c) => c.id)).toEqual(["a"]);
  });

  it("an unconfirmed connection is under no tenant, even beside a confirmed one with that ID", () => {
    const typed = { lastSuccessfulSyncAt: null };
    const [client] = groupByTenant([azure("a"), azure("b", typed)], [graph("g", typed)], []);
    expect(client!.tenants).toHaveLength(1);
    expect(client!.tenants[0]!.azure.map((c) => c.id)).toEqual(["a"]);
    expect(client!.unconfirmed.azure.map((c) => c.id)).toEqual(["b"]);
    expect(client!.unconfirmed.graph.map((c) => c.id)).toEqual(["g"]);
  });

  it("the name comes from Microsoft, never from a connection or a guest billing link", () => {
    const [client] = groupByTenant([azure("a")], [], [found()]);
    const [own, customer] = client!.tenants;
    expect(tenantName(own!, null)).toBeNull();
    expect(tenantName(own!, found({ kind: "guest_billing", name: "guests" }))).toBeNull();
    expect(tenantName(customer!, found())).toBe("shoppers.example");
  });
});

describe("subscriptions", () => {
  it("belong to a tenant only when Azure said so", () => {
    const c = azure("a");
    expect(subscriptionTenant(sub("s"), c)).toBe("confirmed");
    expect(subscriptionTenant(sub("s", { tenantId: null }), c)).toBe("not_named");
    expect(subscriptionTenant(sub("s", { tenantId: T2 }), c)).toBe("another");
  });

  it("one monitored through another connection is found only within the client", () => {
    const c = azure("a");
    const all = [
      sub("1"),
      sub("2", { connectionId: "b" }),
      sub("3", { connectionId: "b", isSelected: false }),
      sub("4", { connectionId: "x", clientId: "c2" }),
    ];
    expect([...readElsewhere(all, c)]).toEqual([["ext-2", { connectionId: "b", monitored: true }]]);
  });

  it("data that stays stored after an exclusion counts too, and is said", () => {
    const c = azure("a");
    const kept = sub("5", {
      connectionId: "b",
      isSelected: false,
      lastSyncAt: "2026-12-20T10:00:00Z",
    });
    const found = readElsewhere([kept], c).get("ext-5")!;
    expect(found).toEqual({ connectionId: "b", monitored: false });
    expect(elsewhereText(found, "B", false)).toBe(
      "Its data is stored from “B”, where it is excluded. Read here too, its resources and costs would be counted twice.",
    );
    expect(elsewhereText({ ...found, monitored: true }, "B", true)).toBe(
      "Its data is also read through “B”: its resources and costs are counted twice.",
    );
  });

  it("are listed by tenant, those without one last and never under the connection's tenant", () => {
    const list = subscriptionsByTenant(
      [sub("1", { tenantId: null }), sub("2", { tenantId: T2 }), sub("3")],
      [azure("a", { externalTenantName: "Contoso" })],
    );
    expect(list.map((t) => [t.tenantId, t.name, t.subscriptions.map((s) => s.id)])).toEqual([
      [T2, null, ["2"]],
      [T1, "Contoso", ["3"]],
      [null, null, ["1"]],
    ]);
  });
});
