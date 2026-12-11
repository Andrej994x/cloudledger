import { describe, expect, it, vi } from "vitest";
import { safeMetricErrorCode } from "@/lib/cloud/contract";
import { AzureReadClient, sameDuration } from "@/lib/cloud/providers/azure/client";
import {
  ArmTransport,
  AzureApiError,
  AzureThrottledError,
  azureErrorMessage,
  MAX_RETRY_WAIT_MS,
} from "@/lib/cloud/providers/azure/transport";
import { metricWindows } from "@/lib/sync/engine";

/**
 * C1 regression tests (CB-10, CB-12, CB-70): metric windows of complete UTC buckets, response
 * grain validation, transient-failure classification and plain provider error messages.
 */

const SUB = "11111111-2222-4333-8444-555555555555";
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

function client(handler: (url: URL) => Response) {
  const urls: URL[] = [];
  const fetchMock = vi.fn((input: URL | RequestInfo) => {
    const url = new URL(String(input));
    urls.push(url);
    return Promise.resolve(handler(url));
  });
  const t = new ArmTransport(async () => "TEST_ONLY_token", {
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async () => {},
    maxRetries: 0,
  });
  return { c: new AzureReadClient(t), urls };
}

describe("metric windows (CB-10)", () => {
  it("start and end on UTC boundaries and leave out the bucket in progress", () => {
    const now = new Date("2026-12-10T20:47:05.123Z");
    const [daily, hourly] = metricWindows(now, 14);
    expect(daily).toMatchObject({
      interval: "P1D",
      from: "2026-11-26T00:00:00.000Z",
      to: "2026-12-10T00:00:00.000Z",
    });
    expect(hourly).toMatchObject({
      interval: "PT1H",
      from: "2026-12-08T20:00:00.000Z",
      to: "2026-12-10T20:00:00.000Z",
    });
    for (const w of [daily!, hourly!]) {
      expect(w.fromMs % w.sizeMs).toBe(0);
      expect(w.toMs % w.sizeMs).toBe(0);
      expect(w.toMs).toBeLessThanOrEqual(now.getTime());
    }
  });

  it("are identical for every run within the same hour (repeat syncs read the same buckets)", () => {
    const a = metricWindows(new Date("2026-12-10T20:00:00.000Z"), 14);
    const b = metricWindows(new Date("2026-12-10T20:59:59.999Z"), 14);
    expect(a).toEqual(b);
  });
});

describe("metric response grain (CB-10)", () => {
  const query = {
    from: "2026-12-01T00:00:00Z",
    to: "2026-12-03T00:00:00Z",
    interval: "P1D" as const,
    aggregation: "Average" as const,
  };

  it("requests the aligned timespan unchanged", async () => {
    const { c, urls } = client(() => json({ interval: "P1D", value: [] }));
    await c.metrics(`/subscriptions/${SUB}/x`, ["Percentage CPU"], query);
    expect(urls[0]!.searchParams.get("timespan")).toBe("2026-12-01T00:00:00Z/2026-12-03T00:00:00Z");
    expect(urls[0]!.searchParams.get("interval")).toBe("P1D");
  });

  it("uses no point of a response in another grain", async () => {
    const { c } = client(() =>
      json({
        interval: "PT1H",
        value: [
          {
            name: { value: "Percentage CPU" },
            timeseries: [{ data: [{ timeStamp: "2026-12-01T00:00:00Z", average: 5 }] }],
          },
        ],
      }),
    );
    const res = await c.metrics(`/subscriptions/${SUB}/x`, ["Percentage CPU"], query);
    expect(res.get("Percentage CPU")).toEqual({ points: [], errorCode: "IntervalAdjusted" });
  });
});

describe("equivalent grain spellings (C1-08)", () => {
  it("treats equal durations as the same grain and anything unparsable as different", () => {
    expect(sameDuration("PT1H", "PT1H")).toBe(true);
    expect(sameDuration("PT60M", "PT1H")).toBe(true);
    expect(sameDuration("PT24H", "P1D")).toBe(true);
    expect(sameDuration("P1DT0H", "P1D")).toBe(true);
    expect(sameDuration("PT30M", "PT1H")).toBe(false);
    expect(sameDuration("P1M", "P1D")).toBe(false);
    expect(sameDuration("P", "P1D")).toBe(false);
    expect(sameDuration("PT", "PT1H")).toBe(false);
  });

  it("keeps the points of a response whose grain is spelled differently", async () => {
    const { c } = client(() =>
      json({
        interval: "PT24H",
        value: [
          {
            name: { value: "Percentage CPU" },
            timeseries: [{ data: [{ timeStamp: "2026-12-01T00:00:00Z", average: 5 }] }],
          },
        ],
      }),
    );
    const res = await c.metrics(`/subscriptions/${SUB}/x`, ["Percentage CPU"], {
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-03T00:00:00Z",
      interval: "P1D",
      aggregation: "Average",
    });
    expect(res.get("Percentage CPU")?.points).toHaveLength(1);
  });
});

describe("metric error codes are allowlisted (CX-C1-01)", () => {
  it("maps anything unknown, including provider text, to ProviderError", () => {
    expect(safeMetricErrorCode("NotReturned")).toBe("NotReturned");
    expect(safeMetricErrorCode("IntervalAdjusted")).toBe("IntervalAdjusted");
    expect(safeMetricErrorCode("InvalidSamplingType")).toBe("ProviderError");
    expect(safeMetricErrorCode("Bearer eyJ.TEST_ONLY_CANARY")).toBe("ProviderError");
    expect(safeMetricErrorCode(42)).toBe("ProviderError");
  });
});

describe("transient failures and plain messages (CB-12, CB-70)", () => {
  it.each([
    [429, true, false],
    [503, true, false],
    [500, true, false],
    [529, true, false],
    [0, true, false],
    [400, false, true],
    [403, false, false],
    [404, false, false],
  ])("HTTP %i: transient %s, invalid request %s", (status, transient, invalid) => {
    const e = new AzureApiError(status, null);
    expect(e.transient).toBe(transient);
    expect(e.invalidRequest).toBe(invalid);
  });

  it("a throttling wait longer than a request waits in place is deferred with its delay", async () => {
    const { c } = client(() =>
      json({}, { status: 429, headers: { "retry-after": String(MAX_RETRY_WAIT_MS / 1000 + 60) } }),
    );
    const err = await c
      .metrics(`/subscriptions/${SUB}/x`, ["m"], {
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-02T00:00:00Z",
        interval: "P1D",
        aggregation: "Average",
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AzureThrottledError);
    const t = err as AzureThrottledError;
    expect(t.transient).toBe(true);
    expect(t.retryAfterMs).toBe(MAX_RETRY_WAIT_MS + 60_000);
    expect(t.message).toMatch(/throttling/);
    expect(t.message).toMatch(/6 minutes/);
  });

  it("never shows a bare status or the meaningless 'Other' code", () => {
    for (const status of [400, 401, 403, 404, 408, 429, 500, 503, 529]) {
      const text = azureErrorMessage(status, "Other");
      expect(text).not.toMatch(/Other/);
      expect(text).not.toMatch(/^Azure returned HTTP \d+$/);
      expect(text).toContain(`HTTP ${status}`);
    }
    expect(azureErrorMessage(429, "Other")).toMatch(/limiting requests \(throttling/);
    // No message promises an automatic retry: whether one is queued is decided later and
    // shown from the queued job itself (CX-C1-06).
    for (const status of [0, 408, 429, 500, 501, 503, 529])
      expect(azureErrorMessage(status, null)).not.toMatch(/automatic|later/i);
    // "Retried" is said only for statuses the transport actually retries.
    expect(azureErrorMessage(429, null)).toMatch(/waited and retried/);
    expect(azureErrorMessage(503, null)).toMatch(/after CloudLedger retried/);
    expect(azureErrorMessage(529, null)).not.toMatch(/retried/);
    expect(azureErrorMessage(501, null)).not.toMatch(/retried|temporary/);
    expect(new AzureThrottledError(429, 600_000).message).not.toMatch(/automatic/);
    expect(azureErrorMessage(403, "AuthorizationFailed")).toMatch(
      /not allowed to read this \(HTTP 403, AuthorizationFailed\)\. Grant the read-only role/,
    );
  });
});
