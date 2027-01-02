import { describe, expect, it } from "vitest";
import {
  directoryKind,
  foundSource,
  foundStatus,
  linkedDirectories,
  tenantIdOf,
  unconnectedDirectories,
} from "@/lib/domain/customer-directories";
import { readLinkedDirectories } from "@/lib/data/linked-directories";
import type { ConnectionStatus, Resource } from "@/lib/domain/types";

/**
 * Finding directories in stored Azure data: only what Azure states with certainty, per client,
 * and never another client's connection (owner request 2026-12-25).
 */
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const T1 = "00000000-0000-4000-8000-0000000000d1";
const T2 = "00000000-0000-4000-8000-0000000000d2";
const CIAM = "Microsoft.AzureActiveDirectory/ciamDirectories";
const B2C = "microsoft.azureactivedirectory/b2cdirectories";
const GUEST = "microsoft.azureactivedirectory/guestusages";

type Row = Parameters<typeof linkedDirectories>[0][number];
const row = ({ tenantId = T1, ...r }: Partial<Row> & { tenantId?: unknown } = {}): Row => ({
  id: "r1",
  clientId: A,
  name: "customers.example",
  providerType: CIAM,
  properties: { tenantId },
  lastSeenAt: "2026-12-20T10:00:00Z",
  deletedAt: null,
  missingSince: null,
  ...r,
});
const azure = (clientId: string, tenant: string, status: ConnectionStatus = "active") => ({
  clientId,
  externalTenantId: tenant,
  displayName: "Azure",
  status,
});
const graph = (clientId: string, tenant: string) => ({ clientId, externalTenantId: tenant });

describe("directories Azure names", () => {
  it("reads the documented tenant ID of the three linking resource types", () => {
    const found = linkedDirectories([
      row(),
      row({ id: "r2", providerType: B2C, tenantId: T2.toUpperCase(), name: "b2c.example" }),
    ]);
    expect(found.map((d) => [d.kind, d.tenantId, d.resourceId])).toEqual([
      ["b2c", T2, "r2"],
      ["external_id", T1, "r1"],
    ]);
  });

  it.each([
    ["another type that carries a tenantId", row({ providerType: "microsoft.keyvault/vaults" })],
    ["a deleted resource", row({ deletedAt: "2026-12-21T00:00:00Z" })],
    ["no tenant ID", row({ tenantId: null })],
    ["a domain in place of the ID", row({ tenantId: "customers.example" })],
    ["a number", row({ tenantId: 7 })],
  ])("%s names nothing", (_what, r) => {
    expect(linkedDirectories([r])).toEqual([]);
  });

  it("one entry per client and tenant: a customer directory before a billing link, then the newest", () => {
    const [only, ...rest] = linkedDirectories([
      row({ id: "guest", providerType: GUEST, lastSeenAt: "2026-12-24T10:00:00Z" }),
      row({ id: "old", lastSeenAt: "2026-12-01T10:00:00Z" }),
      row({ id: "new", lastSeenAt: "2026-12-22T10:00:00Z" }),
    ]);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ kind: "external_id", resourceId: "new" });
  });

  it("a link Azure still returns comes before one it stopped returning, whatever its type", () => {
    const gone = row({ id: "old", missingSince: "2026-12-10T00:00:00Z" });
    const current = row({ id: "now", providerType: GUEST });
    for (const rows of [
      [gone, current],
      [current, gone],
    ])
      expect(linkedDirectories(rows)).toMatchObject([
        { resourceId: "now", kind: "guest_billing", missingSince: null },
      ]);
  });

  it("reads every page, so that nothing is left out without saying so", async () => {
    const all = Array.from({ length: 501 }, (_, i) =>
      row({ id: `r${i}`, tenantId: i === 500 ? T2 : T1 }),
    );
    const asked: number[] = [];
    const found = await readLinkedDirectories(
      {
        listResources: (q) => {
          asked.push(q.page!);
          const from = (q.page! - 1) * q.pageSize!;
          return Promise.resolve({
            rows: all.slice(from, from + q.pageSize!) as Resource[],
            total: all.length,
          });
        },
      },
      A,
    );
    expect(asked).toEqual([1, 2]);
    expect(found.map((d) => d.tenantId).sort()).toEqual([T1, T2]);
  });

  it("keeps clients apart: a connection of one client does not hide or explain another's", () => {
    const linked = linkedDirectories([row(), row({ id: "r2", clientId: B })]);
    const left = unconnectedDirectories(linked, [], [graph(A, T1.toUpperCase())]);
    expect(left.map((d) => d.clientId)).toEqual([B]);
    expect(JSON.stringify(left)).not.toContain(A);
  });

  it("names the tenant of the Azure connection only next to another connected directory", () => {
    const own = [azure(A, T2)];
    expect(unconnectedDirectories([], own, [])).toEqual([]);
    expect(unconnectedDirectories([], own, [graph(A, T1)])).toMatchObject([
      { kind: "azure", tenantId: T2, resourceId: null },
    ]);
    expect(unconnectedDirectories([], own, [graph(A, T1), graph(A, T2)])).toEqual([]);
    expect(unconnectedDirectories([], [azure(A, T2, "disabled")], [graph(A, T1)])).toEqual([]);
    expect(unconnectedDirectories([], own, [graph(B, T1)])).toEqual([]);
  });

  it("states the source and what is known now", () => {
    const [d] = linkedDirectories([row()]);
    expect(foundSource(d!)).toBe(`Azure inventory, resource type ${CIAM}`);
    expect(foundStatus(d!)).toMatch(/^Not connected to Microsoft Graph\. Azure last returned/);
    const [gone] = linkedDirectories([row({ missingSince: "2026-12-23T00:00:00Z" })]);
    expect(foundStatus(gone!)).toMatch(/has not returned the link since .* is not known\.$/);
    expect(foundSource({ kind: "azure" })).toBe("Azure connection of this client");
    expect(foundStatus({ lastSeenAt: null, missingSince: null })).toBe(
      "Not connected to Microsoft Graph.",
    );
  });

  it("the kind of a connected directory is said only when Azure shows it for that client", () => {
    const linked = linkedDirectories([row()]);
    expect(directoryKind(graph(A, T1), [], linked)).toBe("external_id");
    expect(directoryKind(graph(B, T1), [], linked)).toBeNull();
    expect(directoryKind(graph(A, T2), [azure(A, T2)], linked)).toBe("azure");
    expect(directoryKind(graph(A, T2), [azure(B, T2)], linked)).toBeNull();
  });

  it("takes only a tenant ID", () => {
    expect(tenantIdOf(` ${T1.toUpperCase()} `)).toBe(T1);
    for (const v of [null, undefined, "", "x", `${T1}0`, "contoso.example", 5])
      expect(tenantIdOf(v)).toBeNull();
  });
});
