import { describe, expect, it, vi } from "vitest";
import {
  AzureReadClient,
  joinCostQueries,
  parseCostRows,
} from "@/lib/cloud/providers/azure/client";
import {
  ArmTransport,
  assertReadOnly,
  AzureApiError,
  AzureThrottledError,
  IncompleteResultError,
  MAX_RETRY_WAIT_MS,
  ReadOnlyViolationError,
  retryAfter,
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
    // OD-AZ-14: exactly the subscription-scope forecast.
    ["POST", `/subscriptions/${SUB}/providers/Microsoft.CostManagement/forecast`],
    ["GET", `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks`],
    ["GET", `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments`],
    ["GET", `/subscriptions/${SUB}/providers/Microsoft.Security/pricings`],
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
    // C3 negative guard tests: no other forecast scope, no other Cost Management POST, and no
    // write to the C2–C6 sources.
    ["POST", `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.CostManagement/forecast`],
    [
      "POST",
      "/providers/Microsoft.Billing/billingAccounts/1/providers/Microsoft.CostManagement/forecast",
    ],
    ["POST", `/subscriptions/${SUB}/providers/Microsoft.CostManagement/forecast/extra`],
    ["POST", `/subscriptions/${SUB}/providers/Microsoft.CostManagement/exports/e/run`],
    ["POST", `/subscriptions/${SUB}/providers/Microsoft.CostManagement/generateCostDetailsReport`],
    ["PUT", `/subscriptions/${SUB}/providers/Microsoft.CostManagement/forecast`],
    ["PUT", `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks/l`],
    ["DELETE", `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks/l`],
    ["PUT", `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/r`],
    ["PUT", `/subscriptions/${SUB}/providers/Microsoft.Security/pricings/VirtualMachines`],
    [
      "POST",
      `/subscriptions/${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/triggerEvaluation`,
    ],
    [
      "POST",
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/assessPatches`,
    ],
    ["POST", `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/a/changestate`],
    [
      "POST",
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.RecoveryServices/vaults/v/backupFabrics/Azure/protectionContainers/c/protectedItems/i/backup`,
    ],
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
  it.each([
    [401, "InvalidAuthenticationToken", "error", /access token/i],
    [403, "AuthorizationFailed", "missing_permission", /not allowed/i],
  ] as const)(
    "classifies HTTP %i and stops after one send",
    async (status, code, classification, message) => {
      const { t, fetchMock } = transport(() => json({ error: { code } }, { status }));
      await expect(t.request("GET", ArmTransport.url("/subscriptions"))).rejects.toMatchObject({
        status,
        capabilityStatus: classification,
        transient: false,
        message: expect.stringMatching(message),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([400, 429, 503])("makes one cost attempt at zero retries for HTTP %i", async (status) => {
    const sleep = vi.fn(async () => {});
    const send = vi.fn(async () =>
      json(
        { error: { code: "BadRequest" } },
        {
          status,
          headers: {
            "retry-after": "2",
            "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after": "41",
          },
        },
      ),
    );
    const reader = new AzureReadClient(
      new ArmTransport(async () => "test", { fetch: send, sleep, maxRetries: 0 }),
    );
    const error = await reader.dailyCosts(SUB, "2026-12-01", "2026-12-01").catch((e) => e);
    expect(error).toMatchObject({
      status,
      transient: status !== 400,
      invalidRequest: status === 400,
      retryAfterMs: status === 400 ? null : 41000,
    });
    expect(error.message).not.toMatch(/retried/);
    expect(send).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it("retains the final cost delay after four default retries", async () => {
    const { t, fetchMock } = transport(() =>
      json({}, { status: 429, headers: { "retry-after": "41" } }),
    );
    await expect(
      new AzureReadClient(t).dailyCosts(SUB, "2026-12-01", "2026-12-01"),
    ).rejects.toMatchObject({ status: 429, retryAfterMs: 41000 });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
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
    expect(sleeps).toHaveLength(2);
    for (const ms of sleeps) expect(ms).toBeGreaterThanOrEqual(2000);
  });

  describe("an answer that is cut off after its status", () => {
    /** 200 at once, then half of the body and a broken connection. */
    const cutOff = (name = "TypeError") =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('{"value":[{"id":"first"'));
            const e = new Error("terminated");
            e.name = name;
            c.error(e);
          },
        }),
        { status: 200 },
      );

    it("is asked for again like any other network problem, and nothing of it is used", async () => {
      let n = 0;
      const { t, fetchMock } = transport(() =>
        ++n < 3 ? cutOff() : json({ value: [{ id: "whole" }] }),
      );
      const pages = [];
      for await (const p of t.pages(ArmTransport.url("/subscriptions"), "list")) pages.push(p);
      expect(pages).toEqual([[{ id: "whole" }]]);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(t.requests).toBe(3);
    });

    it("the same for the two query endpoints, which only read", async () => {
      let n = 0;
      const { t } = transport(() => (++n === 1 ? cutOff() : json({ data: [] })));
      const url = ArmTransport.url("/providers/Microsoft.ResourceGraph/resources");
      await expect(t.request("POST", url, { query: "resources" })).resolves.toEqual({ data: [] });
    });

    it.each([
      ["TypeError", "NetworkError"],
      ["TimeoutError", "Timeout"],
    ])("that never arrives is temporary, not malformed (%s)", async (name, code) => {
      const { t, fetchMock } = transport(() => cutOff(name));
      const e = await t.request("GET", ArmTransport.url("/subscriptions")).catch((x) => x);
      expect(e).toBeInstanceOf(AzureApiError);
      expect(e).toMatchObject({ status: 0, code, transient: true, capabilityStatus: "error" });
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it("an exact cost read is repeated too and keeps its digits", async () => {
      let n = 0;
      const { t } = transport(() =>
        ++n === 1 ? cutOff() : new Response('{"cost":0.1234567890123456789}'),
      );
      const got = await t.request<unknown>("GET", ArmTransport.url("/x"), undefined, {
        exactNumberKeys: ["cost"],
      });
      expect(got).toEqual({ cost: "0.1234567890123456789" });
    });

    it("a whole answer that is no JSON is malformed, asked once, and not quoted", async () => {
      const { t, fetchMock } = transport(() => new Response("<html>secret-detail</html>"));
      const e = await t
        .request("GET", ArmTransport.url("/subscriptions"))
        .catch((x: IncompleteResultError) => x);
      expect(e).toBeInstanceOf(IncompleteResultError);
      expect(e).toMatchObject({ reason: "malformed" });
      expect(String(e)).not.toContain("secret-detail");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("server retry delays are never shortened (F-151)", () => {
    const headers = (h: Record<string, string>) => ({ headers: new Headers(h) });
    const now = Date.parse("2026-12-07T12:00:00Z");

    it("reads seconds and HTTP dates from every documented header, taking the longest", () => {
      expect(retryAfter(headers({ "retry-after": "120" }), now)).toBe(120_000);
      expect(retryAfter(headers({ "retry-after": "1.5" }), now)).toBe(1500);
      expect(
        retryAfter(headers({ "retry-after": new Date(now + 90_000).toUTCString() }), now),
      ).toBe(90_000);
      expect(
        retryAfter(
          headers({
            "retry-after": "5",
            "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after": "40",
          }),
          now,
        ),
      ).toBe(40_000);
      for (const name of [
        "x-ms-ratelimit-microsoft.costmanagement-entity-retry-after",
        "x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after",
        "x-ms-ratelimit-microsoft.consumption-retry-after",
      ])
        expect(retryAfter(headers({ [name]: "30" }), now)).toBe(30_000);
    });

    it("treats zero and past dates as no wait, and ignores invalid values", () => {
      expect(retryAfter(headers({ "retry-after": "0" }), now)).toBe(0);
      expect(
        retryAfter(headers({ "retry-after": new Date(now - 60_000).toUTCString() }), now),
      ).toBe(0);
      expect(retryAfter(headers({ "retry-after": "-5" }), now)).toBeNull();
      expect(retryAfter(headers({ "retry-after": "soon" }), now)).toBeNull();
      expect(retryAfter(headers({}), now)).toBeNull();
    });

    it("waits the full 120 seconds before retrying", async () => {
      let n = 0;
      const sleeps: number[] = [];
      const t = new ArmTransport(async () => "t", {
        fetch: (async () =>
          ++n < 2
            ? json({}, { status: 429, headers: { "retry-after": "120" } })
            : json({ ok: true })) as unknown as typeof fetch,
        sleep: async (ms) => void sleeps.push(ms),
      });
      await expect(t.request("GET", ArmTransport.url("/subscriptions"))).resolves.toEqual({
        ok: true,
      });
      expect(sleeps).toHaveLength(1);
      expect(sleeps[0]).toBeGreaterThanOrEqual(120_000);
    });

    it("defers a read whose wait exceeds the budget instead of retrying early", async () => {
      const sleeps: number[] = [];
      const fetchMock = vi.fn(async () =>
        json({}, { status: 429, headers: { "retry-after": String(MAX_RETRY_WAIT_MS / 1000 + 1) } }),
      );
      const t = new ArmTransport(async () => "t", {
        fetch: fetchMock as unknown as typeof fetch,
        sleep: async (ms) => void sleeps.push(ms),
      });
      const err = await t.request("GET", ArmTransport.url("/subscriptions")).catch((e) => e);
      expect(err).toBeInstanceOf(AzureThrottledError);
      expect(err).toBeInstanceOf(AzureApiError);
      expect((err as Error).message).toMatch(
        /asked CloudLedger to wait 6 minutes; this read was postponed/,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    });

    it("gives up after the retry limit and reports the throttling", async () => {
      const fetchMock = vi.fn(async () =>
        json(
          { error: { code: "TooManyRequests" } },
          { status: 429, headers: { "retry-after": "1" } },
        ),
      );
      const t = new ArmTransport(async () => "t", {
        fetch: fetchMock as unknown as typeof fetch,
        sleep: async () => {},
        maxRetries: 2,
      });
      const err = await t.request("GET", ArmTransport.url("/subscriptions")).catch((e) => e);
      expect(err).toMatchObject({ status: 429 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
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

  it("never answers a request without subscriptions as complete, and sends nothing (C1-14)", async () => {
    const { client, bodies } = graph(() => ({ data: [{ id: "a" }] }));
    await expect(client.resourceGraph("q", [])).resolves.toEqual({
      rows: [],
      complete: false,
      reason: "no_subscriptions",
    });
    expect(bodies).toEqual([]);
  });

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
          {
            name: { value: "Disk Read Bytes" },
            // Provider text, here with a canary, is never passed on (CX-C1-01).
            errorCode: "InvalidSamplingType TEST_ONLY_CANARY Bearer abc",
            timeseries: [],
          },
        ],
      }),
    );
    const res = await new AzureReadClient(t).metrics(
      `/subscriptions/${SUB}/x`,
      ["Percentage CPU", "Disk Read Bytes", "Network In Total"],
      { from: "a", to: "b", interval: "P1D", aggregation: "Average" },
    );
    expect(res.get("Percentage CPU")?.errorCode).toBeNull();
    expect(res.get("Disk Read Bytes")).toEqual({ points: [], errorCode: "ProviderError" });
    expect(JSON.stringify([...res])).not.toContain("TEST_ONLY_CANARY");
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
          columns: COLS("ServiceName"),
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

describe("cost query contract (F-01, F-156)", () => {
  it("sends two documented queries with at most two group-by clauses each, and joins them", async () => {
    const { t, fetchMock } = transport((_url, init) => {
      const body = JSON.parse(String(init.body)) as {
        dataset: { grouping: { name: string }[] };
      };
      const dim = body.dataset.grouping[1]!.name;
      return json({
        properties: {
          columns: COLS(dim),
          rows:
            dim === "ServiceName"
              ? [[7.5, 20261201, "/subscriptions/x/rg/r", "Storage", "EUR"]]
              : [
                  [8, 20261201, "/subscriptions/x/rg/r", "Usage", "EUR"],
                  [-0.5, 20261201, "/subscriptions/x/rg/r", "Refund", "EUR"],
                ],
        },
      });
    });
    const rows = await new AzureReadClient(t).dailyCosts(SUB, "2026-12-01", "2026-12-02");
    const bodies = fetchMock.mock.calls.map(
      ([, init]) =>
        JSON.parse(String(init!.body)) as {
          type: string;
          dataset: { granularity: string; grouping: { type: string; name: string }[] };
        },
    );
    expect(bodies).toHaveLength(2);
    for (const b of bodies) {
      expect(b.type).toBe("ActualCost");
      expect(b.dataset.granularity).toBe("Daily");
      expect(b.dataset.grouping.length).toBeLessThanOrEqual(2);
    }
    expect(bodies.map((b) => b.dataset.grouping.map((g) => g.name))).toEqual([
      ["ResourceId", "ServiceName"],
      ["ResourceId", "ChargeType"],
    ]);
    expect(rows.map((r) => [r.serviceName, r.chargeType, r.cost])).toEqual([
      ["Storage", "usage", 8],
      ["Storage", "refund", -0.5],
    ]);
  });

  it("reports the documented HTTP 204 as unavailable, never as zero cost", async () => {
    const { t } = transport(() => new Response(null, { status: 204 }));
    const err = await new AzureReadClient(t)
      .dailyCosts(SUB, "2026-12-01", "2026-12-02")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AzureApiError);
    expect(err).toMatchObject({ status: 204, capabilityStatus: "unsupported" });
    expect((err as Error).message).toMatch(/no data is available/);
  });
});

const COLS = (dim: string) => [
  { name: "Cost" },
  { name: "UsageDate" },
  { name: "ResourceId" },
  { name: dim },
  { name: "Currency" },
];

describe("parseCostRows (F-03)", () => {
  const parse = (row: unknown[]) => parseCostRows(COLS("ChargeType"), [row], "ChargeType");

  it("reads rows by column name and normalizes dates and currency", () => {
    expect(
      parseCostRows(
        COLS("ServiceName"),
        [
          [12.3, 20261201, "/subscriptions/x/r", "Virtual Machines", "eur"],
          ["-4.5", "2026-12-02T00:00:00", null, null, "USD"],
          [0, 20261203, null, "Storage", "EUR"],
        ],
        "ServiceName",
      ),
    ).toEqual([
      {
        usageDate: "2026-12-01",
        resourceId: "/subscriptions/x/r",
        value: "Virtual Machines",
        cost: 12.3,
        currency: "EUR",
      },
      { usageDate: "2026-12-02", resourceId: null, value: null, cost: -4.5, currency: "USD" },
      { usageDate: "2026-12-03", resourceId: null, value: "Storage", cost: 0, currency: "EUR" },
    ]);
  });

  it.each([
    ["null amount", [null, 20261201, null, "Usage", "EUR"]],
    ["empty amount", ["", 20261201, null, "Usage", "EUR"]],
    ["whitespace amount", ["  ", 20261201, null, "Usage", "EUR"]],
    ["non-numeric amount", ["12,5", 20261201, null, "Usage", "EUR"]],
    ["infinite amount", ["1e999", 20261201, null, "Usage", "EUR"]],
    ["missing currency", [1, 20261201, null, "Usage", null]],
    ["invalid currency", [1, 20261201, null, "Usage", "EURO"]],
    ["invalid date", [1, "yesterday", null, "Usage", "EUR"]],
    ["not a row", "x"],
  ])("rejects a %s instead of dropping it or reading zero", (_label, row) => {
    expect(() => parse(row as unknown[])).toThrow(IncompleteResultError);
  });

  it("rejects a page without the required columns", () => {
    expect(() =>
      parseCostRows(
        [{ name: "Cost" }, { name: "UsageDate" }, { name: "Currency" }],
        [],
        "ServiceName",
      ),
    ).toThrow(IncompleteResultError);
  });
});

describe("joinCostQueries (F-01)", () => {
  const g = (
    resourceId: string | null,
    value: string,
    cost: number,
    currency = "EUR",
    day = "2026-12-01",
  ) => ({
    usageDate: day,
    resourceId,
    value,
    cost,
    currency,
  });

  it("splits a single service by charge type, and a single charge type by service", () => {
    const rows = joinCostQueries(
      [g("/r/vm", "Virtual Machines", 10), g("/r/sa", "Storage", 3), g("/r/sa", "Bandwidth", 1)],
      [g("/r/vm", "Usage", 12), g("/r/vm", "Refund", -2), g("/R/SA", "Usage", 4)],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resourceId: "/r/vm",
          serviceName: "Virtual Machines",
          chargeType: "usage",
          cost: 12,
        }),
        expect.objectContaining({
          resourceId: "/r/vm",
          serviceName: "Virtual Machines",
          chargeType: "refund",
          cost: -2,
        }),
        expect.objectContaining({
          resourceId: "/r/sa",
          serviceName: "Storage",
          chargeType: "usage",
          cost: 3,
        }),
        expect.objectContaining({
          resourceId: "/r/sa",
          serviceName: "Bandwidth",
          chargeType: "usage",
          cost: 1,
        }),
      ]),
    );
    expect(rows).toHaveLength(4);
  });

  it("marks a split it cannot determine as mixed, keeping exact service amounts", () => {
    const rows = joinCostQueries(
      [g(null, "Reservations", 100), g(null, "Marketplace", 20)],
      [g(null, "Purchase", 110), g(null, "Refund", 10)],
    );
    expect(rows.map((r) => [r.serviceName, r.chargeType, r.cost])).toEqual([
      ["Reservations", "mixed", 100],
      ["Marketplace", "mixed", 20],
    ]);
  });

  it("keeps currencies and days apart and sums exactly in micro-units", () => {
    const rows = joinCostQueries(
      [
        g("/r", "S", 0.1),
        g("/r", "S", 0.2),
        g("/r", "S", 5, "USD"),
        g("/r", "S", 1, "EUR", "2026-12-02"),
      ],
      [g("/r", "Usage", 0.3), g("/r", "Usage", 5, "USD"), g("/r", "Usage", 1, "EUR", "2026-12-02")],
    );
    expect(rows.map((r) => [r.usageDate, r.currency, r.cost])).toEqual([
      ["2026-12-01", "EUR", 0.3],
      ["2026-12-01", "USD", 5],
      ["2026-12-02", "EUR", 1],
    ]);
  });

  it("treats breakdowns that do not add up as an incomplete read", () => {
    expect(() => joinCostQueries([g("/r", "S", 10)], [g("/r", "Usage", 9)])).toThrow(
      expect.objectContaining({ reason: "inconsistent" }),
    );
    expect(() => joinCostQueries([g("/r", "S", 10)], [])).toThrow(IncompleteResultError);
  });
});

describe("SubscriptionCostDisabled (C1-B3)", () => {
  const costQuery = `/subscriptions/${SUB}/providers/Microsoft.CostManagement/query`;

  it("is a provider-reported restriction: code kept, unsupported, not temporary, sent once", async () => {
    const { t, fetchMock } = transport(() =>
      json({ error: { code: "SubscriptionCostDisabled", message: "ignored" } }, { status: 400 }),
    );
    const err = await t
      .request(
        "POST",
        new URL(`https://management.azure.com${costQuery}?api-version=2023-11-01`),
        {},
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AzureApiError);
    const e = err as AzureApiError;
    expect(e.code).toBe("SubscriptionCostDisabled");
    expect(e.capabilityStatus).toBe("unsupported");
    expect(e.transient).toBe(false);
    expect(e.message).toContain(
      "Microsoft reports that cost data is disabled for this subscription",
    );
    expect(e.message).toContain("HTTP 400, SubscriptionCostDisabled");
    expect(e.message).not.toMatch(/permission|role/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 503])(
    "HTTP %i is never read as the restriction, whatever code it carries",
    (status) => {
      const e = new AzureApiError(status, "SubscriptionCostDisabled");
      expect(e.capabilityStatus).toBe("error");
      expect(e.transient).toBe(true);
      expect(e.message).not.toContain("cost data is disabled");
    },
  );

  it("an unknown code still reaches the reader as Other, and IndirectCostDisabled is unchanged", () => {
    expect(new AzureApiError(400, "SomethingNew").code).toBe("Other");
    const indirect = new AzureApiError(400, "IndirectCostDisabled");
    expect(indirect.capabilityStatus).toBe("unsupported");
    expect(indirect.code).toBe("IndirectCostDisabled");
  });
});
