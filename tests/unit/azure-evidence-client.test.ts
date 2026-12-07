import { describe, expect, it, vi } from "vitest";
import { API_VERSIONS, AzureReadClient, RG_QUERIES } from "@/lib/cloud/providers/azure/client";
import {
  ArmTransport,
  IncompleteResultError,
  ReadOnlyViolationError,
} from "@/lib/cloud/providers/azure/transport";

/**
 * B4 evidence reads (F-15): configuration evidence is read with GET only, at the documented
 * paths and API versions, following every page; an incomplete list throws.
 */

const SUB = "00000000-0000-0000-0000-000000000001";
const SERVER = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Sql/servers/sql1`;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function client(handler: (url: URL) => Response) {
  const calls: { method: string; url: URL }[] = [];
  const fetchMock = vi.fn((input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", url });
    return Promise.resolve(handler(url));
  });
  const t = new ArmTransport(async () => "TEST_ONLY_token", {
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async () => {},
  });
  return { c: new AzureReadClient(t), calls };
}

describe("configuration evidence reads", () => {
  it("lists SQL firewall rules with GET across every page", async () => {
    const { c, calls } = client((url) =>
      url.searchParams.get("page") === "2"
        ? json({
            value: [
              { name: "b", properties: { startIpAddress: "0.0.0.0", endIpAddress: "0.0.0.0" } },
            ],
          })
        : json({
            value: [
              { name: "a", properties: { startIpAddress: "1.1.1.1", endIpAddress: "1.1.1.1" } },
            ],
            nextLink: `https://management.azure.com${SERVER}/firewallRules?api-version=${API_VERSIONS.sql}&page=2`,
          }),
    );
    const rules = await c.armList(`${SERVER}/firewallRules`, API_VERSIONS.sql);
    expect(rules.map((r) => r.name)).toEqual(["a", "b"]);
    expect(calls.every((x) => x.method === "GET")).toBe(true);
    expect(calls[0]!.url.pathname).toBe(`${SERVER}/firewallRules`);
    expect(calls[0]!.url.searchParams.get("api-version")).toBe("2023-08-01");
  });

  it("reads single settings with GET at the documented paths", async () => {
    const { c, calls } = client(() => json({ properties: { state: "Enabled" } }));
    await c.armGet(`${SERVER}/auditingSettings/default`, API_VERSIONS.sql);
    await c.armGet(
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Web/sites/app/config/web`,
      API_VERSIONS.web,
    );
    await c.armList(
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv/providers/Microsoft.Insights/diagnosticSettings`,
      API_VERSIONS.diagnosticSettings,
    );
    expect(
      calls.map((x) => [
        x.method,
        x.url.pathname.split("/").slice(-2).join("/"),
        x.url.searchParams.get("api-version"),
      ]),
    ).toEqual([
      ["GET", "auditingSettings/default", "2023-08-01"],
      ["GET", "config/web", "2023-12-01"],
      ["GET", "Microsoft.Insights/diagnosticSettings", "2021-05-01-preview"],
    ]);
  });

  it("throws on an incomplete list instead of returning part of it", async () => {
    const { c } = client(() => json({ value: "not a list" }));
    await expect(c.armList(`${SERVER}/firewallRules`, API_VERSIONS.sql)).rejects.toBeInstanceOf(
      IncompleteResultError,
    );
  });

  it("cannot be used to write", async () => {
    const { c } = client(() => json({}));
    // The transport refuses any non-read; armGet is GET by construction.
    await expect(
      (c as unknown as { http: ArmTransport }).http.request(
        "PUT" as never,
        ArmTransport.url(`${SERVER}/firewallRules/x`),
      ),
    ).rejects.toBeInstanceOf(ReadOnlyViolationError);
  });

  it("queries Azure VM backup items from Resource Graph", () => {
    expect(RG_QUERIES.backupItems).toMatch(/^recoveryservicesresources/);
    expect(RG_QUERIES.backupItems).toMatch(/protecteditems/);
    expect(RG_QUERIES.backupItems).toMatch(/AzureIaasVM/);
    expect(RG_QUERIES.backupItems).toMatch(/properties\.sourceResourceId/);
    expect(RG_QUERIES.backupItems).toMatch(/properties\.currentProtectionState/);
  });
});
