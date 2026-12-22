import http from "node:http";
import { once } from "node:events";
import { RG_QUERIES } from "@/lib/cloud/providers/azure/client";
import { SOURCE_QUERIES } from "@/lib/cloud/providers/azure/sources";
import {
  activityRows,
  c2c6ArmRows,
  c2c6GraphRows,
  forecastResponse,
  type C2C6ArmList,
  type C2C6GraphSource,
  advisorRows,
  KNOWN_CONNECTIONS,
  KNOWN_SUBSCRIPTIONS,
  principalOf,
  costResponse,
  defenderRows,
  healthRows,
  resources,
  secureScoreRows,
  serviceHealthRows,
  ownerOfSubscription,
} from "./azure-fixtures";

/**
 * Loopback mock of Microsoft Entra ID (client-credentials token endpoint) and Azure Resource
 * Manager for the network-isolated fixture. It listens on 127.0.0.1 only. Workers reach it
 * through the real ArmTransport, whose fetch is redirected here after the transport has built
 * and checked the logical https://management.azure.com request (read-only allowlist intact).
 *
 * Every fixture connection is its own Entra tenant. A token is bound to the connection whose
 * client secret obtained it (`Call.tenant` is that connection's key); ARM refuses it for a
 * subscription of another connection (401 InvalidAuthenticationTokenTenant) and counts the
 * request as cross-tenant, which the acceptance tests require to stay zero.
 *
 * Control endpoints (loopback only): GET /__calls, POST /__reset, POST /__scenario.
 */

export type MockCapability =
  | "subscriptions"
  | "inventory"
  | "health"
  | "defender"
  | "defenderClosed"
  | "secureScores"
  | "serviceHealth"
  | "advisor"
  | "costs"
  | "activity"
  | "metrics"
  | "arm"
  // C2–C6 (Resource Graph sources by SOURCE_QUERIES name, ARM lists, forecast POST).
  | C2C6GraphSource
  | C2C6ArmList
  | "forecast";

export interface Fault {
  status: number;
  code: string;
  /** Answer the fault this many times, then normally (default: always). */
  times?: number;
  retryAfterSeconds?: number;
}

export interface Scenario {
  /** `${subscriptionKey}:${capability}` → fault. */
  faults?: Record<string, Fault>;
  /** Connection keys whose client secret Entra no longer accepts (revoked or expired). */
  revokedTenants?: string[];
  /** Token lifetime the mock Entra announces (seconds, default 3600). */
  tokenLifetimeSeconds?: number;
  /** Connection keys whose next N ARM requests are refused as expired tokens. */
  rejectTokens?: Record<string, number>;
  /** Added to every ARM answer (ms), so jobs overlap and tokens can expire mid-job. */
  latencyMs?: number;
  /** Cost amount override per subscription key (recovery with a new value). */
  costOverride?: Record<string, number>;
  /** Resource Graph page size (default: the request's $top), to exercise paging. */
  pageSize?: number;
}

export interface Call {
  at: number;
  kind: "token" | MockCapability | "unknown";
  tenant: string | null;
  subscriptions: string[];
  status: number;
  crossTenant: boolean;
  method: string;
  /** Resource Graph page number (0 = first page). */
  page?: number;
}

const RG_KEY = new Map<string, MockCapability>([
  ...Object.entries(RG_QUERIES).map(
    ([k, q]) => [q, (k === "resources" ? "inventory" : k) as MockCapability] as const,
  ),
  ...Object.entries(SOURCE_QUERIES).map(([k, q]) => [q, k as MockCapability] as const),
]);

const ARM_LISTS: [RegExp, C2C6ArmList][] = [
  [/\/providers\/microsoft\.authorization\/locks$/i, "locks"],
  [/\/providers\/microsoft\.authorization\/roleassignments$/i, "roleAssignments"],
  [/\/providers\/microsoft\.authorization\/roledefinitions$/i, "roleDefinitions"],
  [/\/providers\/microsoft\.security\/pricings$/i, "pricings"],
];
const GRAPH_SOURCES = new Set<string>(Object.keys(SOURCE_QUERIES));

export function startMockAzure(port = 0) {
  let scenario: Scenario = {};
  const remaining = new Map<string, number>();
  let calls: Call[] = [];
  let tokenSeq = 0;
  /** token → { tenant, expiresAt } */
  const tokens = new Map<string, { tenant: string; expiresAt: number }>();

  const send = (res: http.ServerResponse, status: number, body: unknown, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = req.method ?? "GET";

    // ---- control -------------------------------------------------------------------
    if (path === "/__calls") return send(res, 200, calls);
    if (path === "/__reset") {
      scenario = {};
      remaining.clear();
      calls = [];
      tokens.clear();
      return send(res, 200, { ok: true });
    }
    if (path === "/__scenario") {
      scenario = JSON.parse(raw || "{}") as Scenario;
      remaining.clear();
      for (const [k, f] of Object.entries(scenario.faults ?? {}))
        if (f.times !== undefined) remaining.set(k, f.times);
      for (const [t, n] of Object.entries(scenario.rejectTokens ?? {}))
        remaining.set(`reject:${t}`, n);
      return send(res, 200, { ok: true });
    }

    // ---- Microsoft Entra ID token endpoint ------------------------------------------
    const tokenPath = /^\/([0-9a-f-]{36})\/oauth2\/v2\.0\/token$/.exec(path);
    if (tokenPath) {
      const form = new URLSearchParams(raw);
      const found = KNOWN_CONNECTIONS.find(
        (x) =>
          x.connection.tenantId === tokenPath[1] && x.connection.appId === form.get("client_id"),
      );
      const tenant = found?.connection;
      const ok =
        !!tenant &&
        form.get("client_id") === tenant.appId &&
        form.get("client_secret") === tenant.secret &&
        !(scenario.revokedTenants ?? []).includes(tenant.key);
      calls.push({
        at: Date.now(),
        kind: "token",
        tenant: tenant?.key ?? null,
        subscriptions: [],
        status: ok ? 200 : 401,
        crossTenant: false,
        method,
      });
      if (!ok)
        return send(res, 401, {
          error: "invalid_client",
          error_description: "AADSTS7000215: Invalid client secret provided. (mock)",
        });
      const lifetime = scenario.tokenLifetimeSeconds ?? 3600;
      const token = `MOCK.${principalOf(tenant)}.${++tokenSeq}`;
      tokens.set(token, { tenant: principalOf(tenant), expiresAt: Date.now() + lifetime * 1000 });
      return send(res, 200, { token_type: "Bearer", expires_in: lifetime, access_token: token });
    }

    // ---- Azure Resource Manager ----------------------------------------------------
    // The token is validated on arrival, as by Azure; the latency is the answer's.
    const arrivedAt = Date.now();
    if (scenario.latencyMs) await new Promise((r) => setTimeout(r, scenario.latencyMs));
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const tok = tokens.get(bearer);
    let kind: Call["kind"] = "unknown";
    let subs: string[] = [];
    const subInPath = /^\/subscriptions\/([0-9a-f-]{36})/i.exec(path)?.[1]?.toLowerCase();
    if (path === "/subscriptions") kind = "subscriptions";
    else if (path.endsWith("/providers/Microsoft.ResourceGraph/resources")) {
      kind = RG_KEY.get(String(body.query)) ?? "unknown";
      subs = ((body.subscriptions as string[]) ?? []).map((s) => s.toLowerCase());
    } else if (path.endsWith("/providers/Microsoft.CostManagement/query")) kind = "costs";
    else if (path.endsWith("/providers/Microsoft.CostManagement/forecast")) kind = "forecast";
    else if (ARM_LISTS.some(([re]) => re.test(path)))
      kind = ARM_LISTS.find(([re]) => re.test(path))![1];
    else if (path.endsWith("/eventtypes/management/values")) kind = "activity";
    else if (path.endsWith("/providers/Microsoft.Insights/metrics")) kind = "metrics";
    else if (subInPath) kind = "arm";
    if (subInPath && !subs.length) subs = [subInPath];
    const owners = new Set(
      subs.map((s) => {
        const o = ownerOfSubscription(s);
        return o ? principalOf(o.connection) : "unknown";
      }),
    );
    const crossTenant = !!tok && [...owners].some((o) => o !== tok.tenant);
    const log = (status: number) =>
      calls.push({
        at: Date.now(),
        kind,
        tenant: tok?.tenant ?? null,
        subscriptions: subs,
        status,
        crossTenant,
        method,
      });

    if (!tok) {
      log(401);
      return send(res, 401, { error: { code: "InvalidAuthenticationToken" } });
    }
    if (tok.expiresAt <= arrivedAt) {
      log(401);
      return send(res, 401, { error: { code: "ExpiredAuthenticationToken" } });
    }
    const reject = remaining.get(`reject:${tok.tenant}`) ?? 0;
    if (reject > 0) {
      remaining.set(`reject:${tok.tenant}`, reject - 1);
      log(401);
      return send(res, 401, { error: { code: "ExpiredAuthenticationToken" } });
    }
    if (crossTenant) {
      log(401);
      return send(res, 401, { error: { code: "InvalidAuthenticationTokenTenant" } });
    }

    // Scripted faults, by subscription and capability.
    for (const s of subs) {
      const key = `${ownerOfSubscription(s)?.sub.key}:${kind}`;
      const fault = scenario.faults?.[key];
      if (!fault) continue;
      const left = remaining.get(key);
      if (left !== undefined) {
        if (left <= 0) continue;
        remaining.set(key, left - 1);
      }
      log(fault.status);
      return send(
        res,
        fault.status,
        { error: { code: fault.code } },
        fault.retryAfterSeconds !== undefined
          ? { "retry-after": String(fault.retryAfterSeconds) }
          : {},
      );
    }

    const fixtures = subs.map((s) => ownerOfSubscription(s)).filter((x) => !!x);
    const rg = (rows: unknown[]) => {
      // Pages as documented: up to $top rows, then $skipToken (here: the next offset).
      const options = (body.options ?? {}) as { $top?: number; $skipToken?: string };
      const size = Math.min(options.$top ?? 1000, scenario.pageSize ?? Number.MAX_SAFE_INTEGER);
      const offset = options.$skipToken ? Number(options.$skipToken.replace(/^p:/, "")) : 0;
      const page = rows.slice(offset, offset + size);
      const next = offset + size < rows.length ? `p:${offset + size}` : undefined;
      calls.push({
        at: Date.now(),
        kind,
        tenant: tok.tenant,
        subscriptions: subs,
        status: 200,
        crossTenant,
        method,
        page: Math.floor(offset / Math.max(size, 1)),
      });
      return send(res, 200, {
        data: page,
        totalRecords: rows.length,
        count: page.length,
        resultTruncated: "false",
        ...(next ? { $skipToken: next } : {}),
      });
    };
    switch (kind) {
      case "subscriptions": {
        const value = KNOWN_SUBSCRIPTIONS.filter(
          (x) => principalOf(x.connection) === tok.tenant,
        ).map((x) => ({
          subscriptionId: x.sub.id,
          displayName: x.sub.name,
          state: "Enabled",
          tenantId: x.connection.tenantId,
        }));
        log(200);
        return send(res, 200, { value });
      }
      case "inventory":
        return rg(fixtures.flatMap((x) => resources(x.sub)));
      case "health":
        return rg(fixtures.flatMap((x) => healthRows(x.sub)));
      case "defender":
        return rg(fixtures.flatMap((x) => defenderRows(x.sub)));
      case "secureScores":
        return rg(fixtures.flatMap((x) => secureScoreRows(x.sub)));
      case "serviceHealth":
        return rg(fixtures.flatMap((x) => serviceHealthRows(x.sub)));
      case "advisor":
        return rg(fixtures.flatMap((x) => advisorRows(x.sub)));
      case "defenderClosed":
        return rg([]);
      case "costs": {
        const x = fixtures[0]!;
        const grouping = (body.dataset as { grouping: { name: string }[] }).grouping;
        const to = (body.timePeriod as { to: string }).to;
        log(200);
        return send(
          res,
          200,
          costResponse(
            x.sub,
            x.connection.currency,
            grouping[1]!.name,
            to,
            scenario.costOverride?.[x.sub.key] ?? x.sub.cost,
          ),
        );
      }
      case "activity":
        log(200);
        return send(res, 200, { value: fixtures.flatMap((x) => activityRows(x.sub)) });
      case "metrics": {
        const names = (url.searchParams.get("metricnames") ?? "").split(",").filter(Boolean);
        log(200);
        return send(res, 200, {
          interval: url.searchParams.get("interval"),
          value: names.map((n) => ({ name: { value: n }, timeseries: [{ data: [] }] })),
        });
      }
      case "arm": {
        const all = fixtures.flatMap((x) => resources(x.sub));
        if (path.endsWith("/resources")) {
          const group = path.split("/resourceGroups/")[1]?.split("/")[0]?.toLowerCase();
          log(200);
          return send(res, 200, {
            value: all.filter((r) => r.resourceGroup.toLowerCase() === group),
          });
        }
        const doc = all.find((r) => r.id.toLowerCase() === path.toLowerCase());
        log(200);
        return send(res, 200, doc ?? { properties: {} });
      }
      case "forecast": {
        const x = fixtures[0]!;
        const period = body.timePeriod as { from: string; to: string };
        if (method !== "POST" || body.includeActualCost !== false) {
          log(400);
          return send(res, 400, { error: { code: "BadRequest" } });
        }
        log(200);
        return send(
          res,
          200,
          forecastResponse(x.sub, x.connection.currency, period.from, period.to),
        );
      }
      case "locks":
      case "roleAssignments":
      case "roleDefinitions":
      case "pricings":
        log(200);
        return send(res, 200, {
          value: fixtures.flatMap((x) => c2c6ArmRows(x.sub, kind as C2C6ArmList)),
        });
      default:
        if (GRAPH_SOURCES.has(kind))
          return rg(fixtures.flatMap((x) => c2c6GraphRows(x.sub, kind as C2C6GraphSource)));
        log(404);
        return send(res, 404, { error: { code: "NotFound" } });
    }
  });
  server.listen(port, "127.0.0.1");
  return {
    server,
    ready: once(server, "listening").then(() => (server.address() as { port: number }).port),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

// Run as a process: `tsx tests/isolated/mock-azure.ts <port>`.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("tests/isolated/mock-azure.ts")) {
  const mock = startMockAzure(Number(process.argv[2] ?? 0));
  void mock.ready.then((port) => process.stdout.write(`mock-azure on 127.0.0.1:${port}\n`));
}
