import { describe, expect, it, vi } from "vitest";
import { AzureReadClient, parseCostRows } from "@/lib/cloud/providers/azure/client";
import {
  ArmTransport,
  assertReadOnly,
  AzureApiError,
  ReadOnlyViolationError,
} from "@/lib/cloud/providers/azure/transport";

const SUB = "11111111-2222-4333-8444-555555555555";
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

function transport(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn((input: URL | RequestInfo, init?: RequestInit) =>
    Promise.resolve(handler(new URL(String(input)), init ?? {})),
  );
  const t = new ArmTransport(async () => "TEST_ONLY_token", {
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async () => {},
  });
  return { t, fetchMock };
}

describe("read-only enforcement", () => {
  it.each([
    ["GET", `/subscriptions/${SUB}/resources`],
    ["POST", "/providers/Microsoft.ResourceGraph/resources"],
    ["POST", `/subscriptions/${SUB}/providers/Microsoft.CostManagement/query`],
  ])("allows %s %s", (method, path) => {
    expect(() => assertReadOnly(method, ArmTransport.url(path))).not.toThrow();
  });

  it.each([
    ["PUT", `/subscriptions/${SUB}/resourceGroups/rg`],
    [
      "PATCH",
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm`,
    ],
    ["DELETE", `/subscriptions/${SUB}/resourceGroups/rg`],
    [
      "POST",
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/start`,
    ],
    ["POST", `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Web/sites/app/restart`],
    [
      "POST",
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/s/listKeys`,
    ],
  ])("blocks %s %s", (method, path) => {
    expect(() => assertReadOnly(method, ArmTransport.url(path))).toThrow(ReadOnlyViolationError);
  });

  it("never sends the token to another origin, even via nextLink", async () => {
    const { t, fetchMock } = transport(() =>
      json({ value: [{ a: 1 }], nextLink: "https://attacker.example/steal" }),
    );
    const pages: unknown[] = [];
    await expect(
      (async () => {
        for await (const p of t.pages(ArmTransport.url("/subscriptions"))) pages.push(p);
      })(),
    ).rejects.toThrow(ReadOnlyViolationError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/^https:\/\/management\.azure\.com\//);
  });

  it("refuses a write before any network call", async () => {
    const { t, fetchMock } = transport(() => json({}));
    await expect(
      t.request(
        "POST" as "GET",
        ArmTransport.url(`/subscriptions/${SUB}/resourceGroups/rg/delete`),
      ),
    ).rejects.toThrow(ReadOnlyViolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("retries and errors", () => {
  it("retries throttled requests honouring Retry-After", async () => {
    let n = 0;
    const sleeps: number[] = [];
    const fetchMock = vi.fn(async () =>
      ++n < 3 ? json({}, { status: 429, headers: { "retry-after": "2" } }) : json({ ok: true }),
    );
    const t = new ArmTransport(async () => "t", {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => void sleeps.push(ms),
    });
    await expect(t.request("GET", ArmTransport.url("/subscriptions"))).resolves.toEqual({
      ok: true,
    });
    expect(sleeps).toEqual([2000, 2000]);
  });

  it("maps permission errors to missing_permission without retrying", async () => {
    const { t, fetchMock } = transport(() =>
      json({ error: { code: "AuthorizationFailed", message: "no access" } }, { status: 403 }),
    );
    const err = await t.request("GET", ArmTransport.url("/subscriptions")).catch((e) => e);
    expect(err).toBeInstanceOf(AzureApiError);
    expect((err as AzureApiError).capabilityStatus).toBe("missing_permission");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps unregistered providers to unsupported", () => {
    expect(new AzureApiError(409, "SubscriptionNotRegistered", "x").capabilityStatus).toBe(
      "unsupported",
    );
  });
});

describe("AzureReadClient", () => {
  it("pages Resource Graph with skip tokens", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { t } = transport((_url, init) => {
      const body = JSON.parse(String(init.body)) as { options: Record<string, unknown> };
      bodies.push(body);
      return body.options.$skipToken
        ? json({ data: [{ id: "b" }] })
        : json({ data: [{ id: "a" }], $skipToken: "tok" });
    });
    const res = await new AzureReadClient(t).resourceGraph("resources", [SUB]);
    expect(res).toEqual({ rows: [{ id: "a" }, { id: "b" }], truncated: false });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ subscriptions: [SUB], query: "resources" });
  });

  it("parses metric series and keeps missing buckets missing", async () => {
    const { t } = transport(() =>
      json({
        value: [
          {
            name: { value: "Percentage CPU" },
            timeseries: [
              {
                data: [
                  { timeStamp: "2026-12-01T00:00:00Z", average: 12.5 },
                  { timeStamp: "2026-12-02T00:00:00Z" },
                ],
              },
            ],
          },
        ],
      }),
    );
    const res = await new AzureReadClient(t).metrics(
      `/subscriptions/${SUB}/x`,
      ["Percentage CPU"],
      {
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-03T00:00:00Z",
        interval: "P1D",
        aggregation: "Average",
      },
    );
    expect(res.get("Percentage CPU")).toEqual([{ timeStamp: "2026-12-01T00:00:00Z", value: 12.5 }]);
  });
});

describe("parseCostRows", () => {
  it("reads rows by column name and normalizes dates and currency", () => {
    const rows = parseCostRows(
      [
        { name: "Cost" },
        { name: "UsageDate" },
        { name: "ResourceId" },
        { name: "ServiceName" },
        { name: "ChargeType" },
        { name: "Currency" },
      ],
      [
        [12.3, 20261201, "/subscriptions/x/r", "Virtual Machines", "Usage", "eur"],
        ["bad", 20261201, null, "X", "Usage", "EUR"],
        [1, 20261202, null, null, "Purchase", "XX"],
      ],
    );
    expect(rows).toEqual([
      {
        usageDate: "2026-12-01",
        resourceId: "/subscriptions/x/r",
        serviceName: "Virtual Machines",
        meterCategory: null,
        resourceGroup: null,
        region: null,
        chargeType: "usage",
        cost: 12.3,
        currency: "EUR",
      },
    ]);
  });
});
