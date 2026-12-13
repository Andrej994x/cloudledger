import { describe, expect, it } from "vitest";
import { API_VERSIONS, type AzureReader } from "@/lib/cloud/providers/azure/client";
import {
  MAX_NETWORK_READS,
  collectSecurityEvidence,
} from "@/lib/cloud/providers/azure/security-evidence";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import type { Resource } from "@/lib/domain/types";

/**
 * CX-R2-01: a VM's public IP check needs its current Azure Resource Manager documents: the VM
 * (for its network interface list) and each NIC it lists, read with GET within the run's
 * evidence budget.
 */

const SUB = "00000000-0000-0000-0000-000000000001";
const base = `/subscriptions/${SUB}/resourceGroups/rg/providers`;
const vmId = (n: number) => `${base}/Microsoft.Compute/virtualMachines/vm${n}`;
const nicId = (n: number, k = 0) => `${base}/Microsoft.Network/networkInterfaces/nic${n}-${k}`;

function vmResource(n: number): Resource {
  return {
    id: `r-vm${n}`,
    clientId: "c",
    connectionId: "x",
    subscriptionId: "s",
    provider: "azure",
    externalId: vmId(n),
    name: `vm${n}`,
    providerType: "microsoft.compute/virtualmachines",
    category: "compute",
    region: "westeurope",
    resourceGroup: "rg",
    sku: null,
    kind: null,
    status: null,
    healthState: null,
    tags: {},
    properties: {},
    firstSeenAt: "2026-12-01T00:00:00Z",
    lastSeenAt: "2026-12-13T00:00:00Z",
    deletedAt: null,
  } as unknown as Resource;
}

/** ARM answers by path: VMs list `nics` NICs each; NIC documents as given. */
function reader(opts: {
  nicsPerVm?: number;
  vmDoc?: (path: string) => unknown;
  nicDoc?: (path: string) => unknown;
}) {
  const calls: { path: string; apiVersion: string }[] = [];
  const r = {
    requestCount: 0,
    async armGet<T>(path: string, apiVersion: string): Promise<T> {
      calls.push({ path, apiVersion });
      const doc = path.includes("/virtualMachines/")
        ? (opts.vmDoc?.(path) ?? {
            properties: {
              networkProfile: {
                networkInterfaces: Array.from({ length: opts.nicsPerVm ?? 1 }, (_, k) => ({
                  id: nicId(Number(/vm(\d+)$/.exec(path)![1]), k),
                })),
              },
            },
          })
        : (opts.nicDoc?.(path) ?? {
            properties: {
              ipConfigurations: [
                {
                  id: `${path}/ipConfigurations/ipconfig1`,
                  properties: { privateIPAllocationMethod: "Dynamic", primary: true },
                },
              ],
            },
          });
      if (doc instanceof Error) throw doc;
      return doc as T;
    },
    async armList<T>(): Promise<T[]> {
      return [];
    },
    async resourceGraph() {
      return { rows: [], complete: true };
    },
  };
  return { reader: r as unknown as AzureReader, calls };
}

const network = (out: { resources: Resource[] }, i = 0) =>
  (out.resources[i]!.properties._cloudledger as Record<string, unknown> | undefined) ?? {};

describe("VM network evidence from Azure Resource Manager (CX-R2-01)", () => {
  it("reads the VM, then each NIC it lists, with GET and the pinned API versions", async () => {
    const { reader: r, calls } = reader({ nicsPerVm: 2 });
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB]);
    expect(calls).toEqual([
      { path: vmId(1), apiVersion: API_VERSIONS.compute },
      { path: nicId(1, 0), apiVersion: API_VERSIONS.network },
      { path: nicId(1, 1), apiVersion: API_VERSIONS.network },
    ]);
    const net = network(out).network as Record<string, unknown>;
    expect(net.networkInterfaces).toEqual([nicId(1, 0), nicId(1, 1)]);
    expect(Object.keys(net.nics as object)).toEqual([
      nicId(1, 0).toLowerCase(),
      nicId(1, 1).toLowerCase(),
    ]);
    expect(typeof net.readAt).toBe("string");
    // Backup query plus three configuration reads.
    expect(out.reads).toBe(4);
    expect(out.notes).toEqual([]);
  });

  it("keeps only the association fields of each IP configuration, as returned", async () => {
    const pip = `${base}/Microsoft.Network/publicIPAddresses/pip`;
    const { reader: r } = reader({
      nicDoc: (path) => ({
        properties: {
          ipConfigurations: [
            {
              id: `${path}/ipConfigurations/a`,
              properties: {
                privateIPAllocationMethod: "Static",
                publicIPAddress: { id: pip, properties: { ipAddress: "x" } },
              },
            },
            { id: `${path}/ipConfigurations/b`, properties: { publicIPAddress: "odd" } },
            { id: `${path}/ipConfigurations/c` },
          ],
        },
      }),
    });
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB]);
    const nics = (network(out).network as { nics: Record<string, unknown> }).nics;
    expect(nics[nicId(1).toLowerCase()]).toEqual({
      ipConfigurations: [
        {
          id: `${nicId(1)}/ipConfigurations/a`,
          properties: { privateIPAllocationMethod: "Static", publicIPAddress: { id: pip } },
        },
        {
          id: `${nicId(1)}/ipConfigurations/b`,
          properties: { privateIPAllocationMethod: null, publicIPAddress: "odd" },
        },
        { id: `${nicId(1)}/ipConfigurations/c`, properties: null },
      ],
    });
  });

  it("a VM read that fails leaves no evidence and names the reason", async () => {
    const { reader: r } = reader({ vmDoc: () => new AzureApiError(403, "AuthorizationFailed") });
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB]);
    const cl = network(out);
    expect(cl.network).toBeUndefined();
    expect((cl.unavailable as Record<string, string>).network).toMatch(/HTTP 403/);
    expect(out.notes.join()).toMatch(/network interfaces .* could not be read for 1 of 1/i);
  });

  it("a NIC read that fails is recorded on that NIC and counted once for the VM", async () => {
    const { reader: r } = reader({
      nicsPerVm: 3,
      nicDoc: (path) =>
        path.endsWith("-0") ? undefined : new AzureApiError(429, "TooManyRequests"),
    });
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB]);
    const net = network(out).network as { nics: Record<string, unknown> };
    expect(net.nics[nicId(1, 1).toLowerCase()]).toEqual({
      unavailable: "HTTP 429 TooManyRequests",
    });
    expect(net.nics[nicId(1, 0).toLowerCase()]).toHaveProperty("ipConfigurations");
    expect(out.notes.join()).toMatch(/for 1 of 1 resource/);
  });

  it("an unreadable NIC list is recorded as such, without NIC reads", async () => {
    const { reader: r, calls } = reader({ vmDoc: () => ({ properties: {} }) });
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB]);
    expect((network(out).network as Record<string, unknown>).networkInterfaces).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it(`stops at ${MAX_NETWORK_READS} network reads per run; the rest are not read and say why`, async () => {
    const vms = Array.from({ length: 120 }, (_, i) => vmResource(i));
    const { reader: r, calls } = reader({ nicsPerVm: 1 });
    const out = await collectSecurityEvidence(vms, r, [SUB]);
    expect(calls).toHaveLength(MAX_NETWORK_READS);
    // 100 VMs fully read; the 101st VM's read is refused.
    expect((network(out, 99).network as Record<string, unknown>).nics).toBeDefined();
    expect(network(out, 100).network).toBeUndefined();
    expect((network(out, 100).unavailable as Record<string, string>).network).toMatch(
      /more than 200 network interface reads/,
    );
  });

  it("shares the run's configuration budget with the other evidence", async () => {
    const { reader: r, calls } = reader({ nicsPerVm: 1 });
    const out = await collectSecurityEvidence([vmResource(1), vmResource(2)], r, [SUB], { max: 3 });
    expect(calls).toHaveLength(3);
    const second = network(out, 1).network as { nics: Record<string, unknown> };
    expect(second.nics[nicId(2).toLowerCase()]).toEqual({
      unavailable: "not read this run: more than 3 configuration reads",
    });
  });

  it("does not read resources that are not virtual machines or were deleted", async () => {
    const { reader: r, calls } = reader({});
    await collectSecurityEvidence(
      [{ ...vmResource(1), deletedAt: "2026-12-01T00:00:00Z" } as Resource],
      r,
      [SUB],
    );
    expect(calls).toEqual([]);
  });
});
