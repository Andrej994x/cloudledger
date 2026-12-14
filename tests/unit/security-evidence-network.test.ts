import { describe, expect, it } from "vitest";
import {
  API_VERSIONS,
  AzureReadClient,
  type AzureReader,
} from "@/lib/cloud/providers/azure/client";
import {
  MAX_EVIDENCE_READS,
  MAX_NETWORK_READS,
  collectSecurityEvidence,
} from "@/lib/cloud/providers/azure/security-evidence";
import {
  ArmTransport,
  AzureApiError,
  type RequestOptions,
} from "@/lib/cloud/providers/azure/transport";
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
    async armGet<T>(path: string, apiVersion: string, o?: RequestOptions): Promise<T> {
      // One request per call, charged like the transport charges it (CX-R3-01).
      o?.budget?.take();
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
    async resourceGraph(_q: string, _s: string[], _r?: number, _p?: number, o?: RequestOptions) {
      o?.budget?.take();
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
    // Backup query plus three ARM requests.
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

  it(`stops at ${MAX_NETWORK_READS} network requests per run; the rest are not read and say why`, async () => {
    const vms = Array.from({ length: 120 }, (_, i) => vmResource(i));
    const { reader: r, calls } = reader({ nicsPerVm: 1 });
    const out = await collectSecurityEvidence(vms, r, [SUB]);
    expect(calls).toHaveLength(MAX_NETWORK_READS);
    // 100 VMs fully read; the 101st VM's read is refused.
    expect((network(out, 99).network as Record<string, unknown>).nics).toBeDefined();
    expect(network(out, 100).network).toBeUndefined();
    expect((network(out, 100).unavailable as Record<string, string>).network).toMatch(
      /more than 200 network interface requests/,
    );
  });

  it("shares the run's request budget with the other evidence, the backup query included", async () => {
    const { reader: r, calls } = reader({ nicsPerVm: 1 });
    // Backup query, both VM documents, the first NIC: four requests; the second NIC is refused.
    const out = await collectSecurityEvidence([vmResource(1), vmResource(2)], r, [SUB], { max: 4 });
    expect(calls).toHaveLength(3);
    expect(out.reads).toBe(4);
    const second = network(out, 1).network as { nics: Record<string, unknown> };
    expect(second.nics[nicId(2).toLowerCase()]).toEqual({
      unavailable: "not read this run: more than 4 configuration requests",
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

/**
 * CX-R3-01: the budgets count HTTP requests, not logical reads. The real client and transport
 * run against a scripted `fetch`; retries after throttling or a temporary error and list pages
 * are requests too.
 */
describe("request budget against HTTP requests (CX-R3-01)", () => {
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  function live(answer: (url: URL, method: string) => Response) {
    const sent: { method: string; url: URL }[] = [];
    const sleeps: number[] = [];
    const fetchMock = async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      sent.push({ method: init?.method ?? "GET", url });
      // Let concurrent reads interleave the way real responses would.
      await new Promise((r) => setTimeout(r, 0));
      return answer(url, init?.method ?? "GET");
    };
    const transport = new ArmTransport(async () => "TEST_ONLY_token", {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    return { reader: new AzureReadClient(transport), sent, sleeps, transport };
  }
  const isGraph = (url: URL) => url.pathname.toLowerCase().includes("microsoft.resourcegraph");
  const isNetwork = (url: URL) => /\/(virtualmachines|networkinterfaces)\//i.test(url.pathname);

  it("retries count: with Azure answering 503 to every VM read, at most 200 network requests are sent", async () => {
    const vms = Array.from({ length: 120 }, (_, i) => vmResource(i));
    const {
      reader: r,
      sent,
      transport,
    } = live((url) =>
      isGraph(url) ? json({ data: [] }) : json({ error: { code: "ServerBusy" } }, 503),
    );
    const out = await collectSecurityEvidence(vms, r, [SUB]);
    expect(sent.filter((s) => isNetwork(s.url))).toHaveLength(MAX_NETWORK_READS);
    // The statistic is the requests actually sent: 200 VM requests and the backup query.
    expect(out.reads).toBe(sent.length);
    expect(transport.requests).toBe(sent.length);
    expect(sent.length).toBe(MAX_NETWORK_READS + 1);
    // Five attempts per VM (one plus four retries): 40 VMs fail with Azure's status, the
    // others are refused by the budget. None passes; each says why.
    const reasons = vms.map(
      (_, i) => (network(out, i).unavailable as Record<string, string>).network,
    );
    expect(reasons.filter((x) => /HTTP 503/.test(x))).toHaveLength(40);
    expect(reasons.filter((x) => /more than 200 network interface requests/.test(x))).toHaveLength(
      80,
    );
    expect(vms.every((_, i) => network(out, i).network === undefined)).toBe(true);
    expect(out.notes.join()).toMatch(/could not be read for 120 of 120/);
  });

  it("concurrent retries cannot pass the run's total either", async () => {
    // SQL servers: two reads each, all throttled; no Retry-After, so the transport backs off.
    const servers = Array.from({ length: 200 }, (_, i) => ({
      ...vmResource(i),
      externalId: `${base}/Microsoft.Sql/servers/sql${i}`,
      providerType: "microsoft.sql/servers",
    }));
    const { reader: r, sent } = live(() => json({ error: { code: "TooManyRequests" } }, 429));
    const out = await collectSecurityEvidence(servers as Resource[], r, [SUB]);
    expect(sent).toHaveLength(MAX_EVIDENCE_READS);
    expect(out.reads).toBe(MAX_EVIDENCE_READS);
  });

  it("a retry the budget refuses is neither waited for nor sent; Retry-After is still honoured", async () => {
    const {
      reader: r,
      sent,
      sleeps,
    } = live((url) =>
      isGraph(url)
        ? json({ data: [] })
        : json({ error: { code: "TooManyRequests" } }, 429, { "retry-after": "7" }),
    );
    // Backup query (1), the VM read (2), two retries (3, 4); the third retry is refused.
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB], { max: 4 });
    expect(sent).toHaveLength(4);
    expect(sleeps).toHaveLength(2);
    expect(sleeps.every((ms) => ms >= 7000)).toBe(true);
    expect((network(out).unavailable as Record<string, string>).network).toMatch(
      /more than 4 configuration requests/,
    );
    expect(out.reads).toBe(4);
  });

  it("list pages count: a list cut short by the budget is not used", async () => {
    const server = {
      ...vmResource(1),
      externalId: `${base}/Microsoft.Sql/servers/sql1`,
      providerType: "microsoft.sql/servers",
    } as Resource;
    const { reader: r, sent } = live((url) => {
      if (url.pathname.endsWith("/auditingSettings/default"))
        return json({ properties: { state: "Enabled" } });
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({
        value: [{ name: `r${page}`, properties: { startIpAddress: "1.1.1.1" } }],
        ...(page < 3
          ? {
              nextLink: `https://management.azure.com${server.externalId}/firewallRules?api-version=${API_VERSIONS.sql}&page=${page + 1}`,
            }
          : {}),
      });
    });
    const out = await collectSecurityEvidence([server], r, [SUB], { max: 3 });
    expect(sent).toHaveLength(3);
    const cl = network(out);
    expect(cl.sqlFirewall).toBeUndefined();
    expect((cl.unavailable as Record<string, string>).sqlFirewall).toMatch(
      /more than 3 configuration requests/,
    );
    expect(out.reads).toBe(3);
  });

  // CX-R4-01: provider-requested delays reach the stage result, so the sync records them.
  it("a delay beyond the run stops further requests and is reported with the longest wait", async () => {
    const vms = Array.from({ length: 10 }, (_, i) => vmResource(i));
    const { reader: r, sent } = live((url) =>
      isGraph(url)
        ? json({ data: [] })
        : json({ error: { code: "TooManyRequests" } }, 429, {
            "retry-after": url.pathname.endsWith("vm1") ? "900" : "600",
          }),
    );
    const out = await collectSecurityEvidence(vms, r, [SUB]);
    // The backup query and the first four VM reads (started together); nothing after them.
    expect(sent).toHaveLength(5);
    expect(out.transient).toEqual({ retryAfterMs: 900_000 });
    const reasons = vms.map(
      (_, i) => (network(out, i).unavailable as Record<string, string>).network,
    );
    expect(reasons.slice(0, 4).every((x) => /HTTP 429/.test(x))).toBe(true);
    expect(
      reasons.slice(4).every((x) => /Azure asked CloudLedger to wait before reading again/.test(x)),
    ).toBe(true);
    expect(vms.every((_, i) => network(out, i).network === undefined)).toBe(true);
  });

  it("a temporary failure without a delay is reported transient, with no wait", async () => {
    const { reader: r } = live((url) =>
      isGraph(url) ? json({ data: [] }) : json({ error: { code: "ServerBusy" } }, 503),
    );
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB]);
    expect(out.transient).toEqual({ retryAfterMs: null });
  });

  it("a budget refusal or a permission error is not transient", async () => {
    const { reader: r } = live((url) =>
      isGraph(url) ? json({ data: [] }) : json({ error: { code: "AuthorizationFailed" } }, 403),
    );
    expect((await collectSecurityEvidence([vmResource(1)], r, [SUB])).transient).toBeUndefined();
    expect(
      (await collectSecurityEvidence([vmResource(1)], r, [SUB], { max: 1 })).transient,
    ).toBeUndefined();
  });

  it("the backup query is charged and read before the per-resource reads", async () => {
    const { reader: r, sent } = live((url) =>
      isGraph(url)
        ? json({ data: [] })
        : url.pathname.toLowerCase().includes("/virtualmachines/")
          ? json({ properties: { networkProfile: { networkInterfaces: [] } } })
          : json({}),
    );
    const out = await collectSecurityEvidence([vmResource(1)], r, [SUB], { max: 1 });
    expect(sent.map((s) => [s.method, isGraph(s.url)])).toEqual([["POST", true]]);
    expect(network(out).backup).toBeDefined();
    expect((network(out).unavailable as Record<string, string>).network).toMatch(
      /more than 1 configuration requests/,
    );
  });
});
