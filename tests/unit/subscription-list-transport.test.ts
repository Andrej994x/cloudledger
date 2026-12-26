import { describe, expect, it, vi } from "vitest";
import { AzureReadClient } from "@/lib/cloud/providers/azure/client";
import {
  ArmTransport,
  ListOnlyViolationError,
  SubscriptionListTransport,
} from "@/lib/cloud/providers/azure/transport";

const SUB = "11111111-2222-4333-8444-555555555555";
const LIST = "https://management.azure.com/subscriptions?api-version=2022-12-01";
const row = { subscriptionId: SUB, displayName: "Sub", state: "Enabled", tenantId: SUB };

function reader(answer: () => Response | Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>(async () => answer());
  const token = vi.fn(async () => "token");
  const sleep = vi.fn(async () => {});
  const transport = new SubscriptionListTransport(token, { fetch: fetchMock, sleep });
  return { client: new AzureReadClient(transport), transport, fetchMock, token, sleep };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// `pnpm sync:controlled --subscriptions-only`: at most one GET of the subscription list leaves.
describe("SubscriptionListTransport", () => {
  it("reads the list with exactly one GET", async () => {
    const r = reader(() => json({ value: [row] }));
    await expect(r.client.listSubscriptions()).resolves.toMatchObject([
      { subscriptionId: SUB, tenantId: SUB },
    ]);
    expect(r.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = r.fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(LIST);
    expect(init).toMatchObject({ method: "GET", redirect: "error" });
    expect(r.client.requestCount).toBe(1);
  });

  it("does not ask twice", async () => {
    const r = reader(() => json({ value: [row] }));
    await r.client.listSubscriptions();
    await expect(r.client.listSubscriptions()).rejects.toBeInstanceOf(ListOnlyViolationError);
    expect(r.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops at a further page without asking for it", async () => {
    const r = reader(() => json({ value: [row], nextLink: `${LIST}&$skiptoken=abc` }));
    await expect(r.client.listSubscriptions()).rejects.toMatchObject({
      name: "IncompleteResultError",
      reason: "page_limit",
    });
    expect(r.fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["throttling", () => json({ error: { code: "TooManyRequests" } }, 429)],
    ["a server error", () => json({}, 503)],
    ["a refusal", () => json({ error: { code: "AuthorizationFailed" } }, 403)],
    ["no answer", () => Promise.reject(new TypeError("fetch failed"))],
  ])("does not repeat the request after %s", async (_name, answer) => {
    const r = reader(answer);
    await expect(r.client.listSubscriptions()).rejects.toThrow();
    expect(r.fetchMock).toHaveBeenCalledTimes(1);
    expect(r.sleep).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", "https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=x"],
    ["GET", "https://management.azure.com/subscriptions/"],
    ["GET", `https://management.azure.com/subscriptions/${SUB}?api-version=2022-12-01`],
    ["GET", `https://management.azure.com/subscriptions/${SUB}/resources?api-version=2021-04-01`],
    ["GET", "https://management.azure.com/tenants?api-version=2022-12-01"],
    ["GET", "https://graph.microsoft.com/subscriptions?api-version=2022-12-01"],
    ["POST", "https://management.azure.com/subscriptions?api-version=2022-12-01"],
    [
      "POST",
      "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01",
    ],
  ] as const)("blocks %s %s before a token is asked for", async (method, url) => {
    const r = reader(() => json({ value: [] }));
    await expect(r.transport.request(method, new URL(url))).rejects.toBeInstanceOf(
      ListOnlyViolationError,
    );
    expect(r.token).not.toHaveBeenCalled();
    expect(r.fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing for any other read of the Azure client", async () => {
    const r = reader(() => json({ value: [] }));
    const others = Object.getOwnPropertyNames(AzureReadClient.prototype).filter(
      (n) => !["constructor", "requestCount", "listSubscriptions"].includes(n),
    );
    expect(others.length).toBeGreaterThan(5);
    const client = r.client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const day = { from: "2026-12-01", to: "2026-12-02", interval: "P1D", aggregation: "Total" };
    for (const name of others)
      for (const args of [
        [SUB, "2026-12-01", "2026-12-02"],
        ["resources", [SUB]],
        [`/subscriptions/${SUB}/resourceGroups/a/providers/b/c/d`, ["x"], day],
        [`/subscriptions/${SUB}/x`, "2021-04-01", "operation"],
      ])
        try {
          await client[name]!(...args);
        } catch {
          // Refused, or the arguments did not fit; what counts is that nothing was sent.
        }
    expect(r.fetchMock).not.toHaveBeenCalled();
    expect(r.token).not.toHaveBeenCalled();
  });

  it("leaves the ordinary transport as it was", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json({ value: [row] }));
    const t = new ArmTransport(async () => "token", { fetch: fetchMock });
    const client = new AzureReadClient(t);
    await client.listSubscriptions();
    await client.listSubscriptions();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
