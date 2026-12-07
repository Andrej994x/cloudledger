import { describe, expect, it, vi } from "vitest";
import { AzureReadClient, parseCostRows } from "@/lib/cloud/providers/azure/client";
import {
  ArmTransport,
  assertReadOnly,
  AzureApiError,
  IncompleteResultError,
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
        for await (const p of t.pages(ArmTransport.url("/subscriptions"), "subscription list"))
          pages.push(p);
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
    expect(new AzureApiError(409, "SubscriptionNotRegistered").capabilityStatus).toBe(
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
    expect(res).toEqual({ rows: [{ id: "a" }, { id: "b" }], complete: true });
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
    expect(res.get("Percentage CPU")).toEqual({
      points: [{ timeStamp: "2026-12-01T00:00:00Z", value: 12.5 }],
      errorCode: null,
    });
  });
});

/**
 * B2-W1 (F-12, F-150, F-256, F-186, F-02): provider reads report incompleteness explicitly
 * instead of returning a complete-looking result.
 */
describe("read completeness", () => {
  const graph = (pages: (o: Record<string, unknown>) => Record<string, unknown>) => {
    const bodies: Record<string, unknown>[] = [];
    const { t } = transport((_url, init) => {
      const body = JSON.parse(String(init.body)) as { options: Record<string, unknown> };
      bodies.push(body.options);
      return json(pages(body.options));
    });
    return { client: new AzureReadClient(t), bodies };
  };

  it("flags resultTruncated without a skip token (F-12)", async () => {
    for (const flag of [true, "true"]) {
      const { client } = graph(() => ({ data: [{ id: "a" }], resultTruncated: flag }));
      await expect(client.resourceGraph("q", [SUB])).resolves.toEqual({
        rows: [{ id: "a" }],
        complete: false,
        reason: "result_truncated",
      });
    }
  });

  it("flags fewer rows than totalRecords", async () => {
    const { client } = graph(() => ({ data: [{ id: "a" }], totalRecords: 5 }));
    await expect(client.resourceGraph("q", [SUB])).resolves.toMatchObject({
      complete: false,
      reason: "result_truncated",
    });
  });

  it("stops on a repeated skip token without looping (F-256)", async () => {
    const { client, bodies } = graph(() => ({ data: [], $skipToken: "same" }));
    await expect(client.resourceGraph("q", [SUB])).resolves.toMatchObject({
      complete: false,
      reason: "repeated_token",
    });
    expect(bodies).toHaveLength(2);
  });

  it("stops at the page limit with continuation outstanding", async () => {
    let n = 0;
    const { client, bodies } = graph(() => ({ data: [{ id: n }], $skipToken: `t${n++}` }));
    await expect(client.resourceGraph("q", [SUB], 50_000, 1001)).resolves.toMatchObject({
      complete: false,
      reason: "page_limit",
    });
    expect(bodies).toHaveLength(1001);
  });

  it("rejects a malformed Resource Graph page", async () => {
    const { client } = graph(() => ({ rows: [] }));
    await expect(client.resourceGraph("q", [SUB])).rejects.toBeInstanceOf(IncompleteResultError);
  });

  it("GET pagination never ends normally with a link outstanding (F-150)", async () => {
    let n = 0;
    const { t, fetchMock } = transport(() =>
      json({ value: [{ n }], nextLink: `https://management.azure.com/next/${n++}` }),
    );
    const read = async (max: number) => {
      const out: unknown[] = [];
      for await (const p of t.pages(ArmTransport.url("/subscriptions"), "subscription list", max))
        out.push(...p);
      return out;
    };
    await expect(read(3)).rejects.toMatchObject({ reason: "page_limit" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const loop = transport(() =>
      json({ value: [], nextLink: "https://management.azure.com/same" }),
    );
    const pages: unknown[] = [];
    await expect(
      (async () => {
        for await (const p of loop.t.pages(ArmTransport.url("/x"), "x")) pages.push(p);
      })(),
    ).rejects.toMatchObject({ reason: "repeated_token" });
    expect(loop.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a subscription list that does not finish fails discovery", async () => {
    let n = 0;
    const { t } = transport(() =>
      json({
        value: [{ subscriptionId: `s${n}` }],
        nextLink: `https://management.azure.com/p/${n++}`,
      }),
    );
    await expect(new AzureReadClient(t).listSubscriptions()).rejects.toBeInstanceOf(
      IncompleteResultError,
    );
  });

  it("reads activity past 5,000 events and marks a capped read partial", async () => {
    let n = 0;
    const event = () => ({
      eventDataId: `e${n++}`,
      eventTimestamp: "2026-12-01T00:00:00Z",
      operationName: { value: "Microsoft.Compute/virtualMachines/write" },
    });
    const { t } = transport((url) => {
      const page = Number(new URL(String(url)).searchParams.get("page") ?? 0);
      return json({
        value: Array.from({ length: 2000 }, event),
        ...(page < 3
          ? { nextLink: `https://management.azure.com/subscriptions/${SUB}/x?page=${page + 1}` }
          : {}),
      });
    });
    const client = new AzureReadClient(t);
    const full = await client.activityLog(SUB, "a", "b");
    expect(full.complete).toBe(true);
    expect(full.rows).toHaveLength(8000);
    n = 0;
    const capped = await client.activityLog(SUB, "a", "b", 2);
    expect(capped).toMatchObject({ complete: false, reason: "page_limit" });
    expect(capped.rows).toHaveLength(4000);
  });

  it("reports per-metric errors returned with HTTP 200 (F-186)", async () => {
    const { t } = transport(() =>
      json({
        value: [
          {
            name: { value: "Percentage CPU" },
            errorCode: "Success",
            timeseries: [{ data: [{ timeStamp: "2026-12-01T00:00:00Z", average: 1 }] }],
          },
          { name: { value: "Disk Read Bytes" }, errorCode: "InvalidSamplingType", timeseries: [] },
        ],
      }),
    );
    const res = await new AzureReadClient(t).metrics(
      `/subscriptions/${SUB}/x`,
      ["Percentage CPU", "Disk Read Bytes", "Network In Total"],
      { from: "a", to: "b", interval: "P1D", aggregation: "Average" },
    );
    expect(res.get("Percentage CPU")?.errorCode).toBeNull();
    expect(res.get("Disk Read Bytes")).toEqual({ points: [], errorCode: "InvalidSamplingType" });
    expect(res.get("Network In Total")).toEqual({ points: [], errorCode: "NotReturned" });
  });

  it("cost reads fail closed on malformed, cyclic or capped results (F-02)", async () => {
    const cost = (body: unknown) =>
      new AzureReadClient(transport(() => json(body)).t).dailyCosts(
        SUB,
        "2026-12-01",
        "2026-12-02",
      );
    await expect(cost({ properties: { rows: [] } })).rejects.toMatchObject({ reason: "malformed" });
    await expect(cost({})).rejects.toMatchObject({ reason: "malformed" });
    await expect(
      cost({
        properties: {
          columns: [{ name: "Cost" }, { name: "UsageDate" }, { name: "Currency" }],
          rows: [],
          nextLink: `https://management.azure.com/subscriptions/${SUB}/providers/Microsoft.CostManagement/query?x=1`,
        },
      }),
    ).rejects.toMatchObject({ reason: "repeated_token" });
  });

  it("confirms a resource group as gone only on ResourceGroupNotFound", async () => {
    const answer = (status: number, code: string) =>
      new AzureReadClient(
        transport(() => json({ error: { code } }, { status })).t,
      ).resourceGroupResourceIds(SUB, "rg");
    await expect(answer(404, "ResourceGroupNotFound")).resolves.toBeNull();
    await expect(answer(403, "AuthorizationFailed")).rejects.toBeInstanceOf(AzureApiError);
    await expect(answer(404, "NotFound")).rejects.toBeInstanceOf(AzureApiError);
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
