import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sealCredential } from "@/lib/encryption/vault";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  type TestUser,
} from "../integration/helpers";
import { principalOf, SCALE_ORGANIZATIONS, type FixtureConnection } from "./azure-fixtures";
import {
  mockControl,
  queueJob,
  requireIsolated,
  runWorkers,
  type SeededConnection,
} from "./harness";
import { startMockAzure, type Call } from "./mock-azure";
import { loopbackArmFetch, mockEntraTokenProvider } from "./mock-entra";
import { runControlledSync } from "@/lib/sync/controlled-sync";
import { createAzureReaderFactory } from "@/lib/sync/worker";
import { leaseClient } from "../integration/helpers";

/**
 * C2–C6 §6 scalability scenario in the network-isolated fixture: 10 organizations, 20
 * connections and 50 subscriptions (one large client of 1,520 resources over two Resource Graph
 * pages, small clients, a principal shared by two connections of one tenant, a principal shared
 * by connections of two organizations, two applications in one tenant), 6 concurrent Worker
 * processes. It measures requests, durations, queue waits, peak memory, paging and retries, and
 * checks data isolation, repeated Full Sync, Microsoft's quota scopes (Resource Graph per
 * principal, Cost Management per tenant) and forecast recovery. Synthetic values only; the
 * evidence is written to /tmp/cloudledger-isolated-scale.json in the runner.
 */
requireIsolated();

const WORKERS = 6;
const EVIDENCE: Record<string, unknown> = {};
const note = (key: string, value: unknown) => (EVIDENCE[key] = value);

const C2_C6 = [
  "change_history",
  "locks",
  "rbac",
  "defender_plans",
  "policy",
  "cost_forecast",
  "monitor_alerts",
  "backup_items",
  "backup_jobs",
  "patch_assessment",
  "impacted_resources",
  "maintenance",
] as const;

const db = admin();
const sql = rawDb();
let mock: ReturnType<typeof startMockAzure>;
let mockUrl: string;
let control: ReturnType<typeof mockControl>;
const seeded: (SeededConnection & { orgKey: string })[] = [];
const owners = new Map<string, TestUser>();
let restricted: TestUser;

const conn = (key: string) => seeded.find((c) => c.fixture.key === key)!;
const orgId = (key: string) => seeded.find((c) => c.orgKey === key)!.orgId;
const scaleOrgIds = () => [...new Set(seeded.map((c) => c.orgId))];
const resourcesOf = (f: FixtureConnection) =>
  f.subscriptions.reduce((n, s) => n + 2 + (s.extra ?? 0), 0);

/** Ages today's forecasts by a day: Microsoft asks for at most one read a day (P-21). */
const nextDay = async () => {
  await sql`update public.cost_forecasts set retrieved_at = retrieved_at - interval '1 day'
       where organization_id = any(${scaleOrgIds()}::uuid[])`;
  await sql`update public.cloud_subscriptions set forecast_read_at = forecast_read_at - interval '1 day'
       where organization_id = any(${scaleOrgIds()}::uuid[]) and forecast_read_at is not null`;
};

function perKind(calls: Call[]) {
  const out: Record<string, number> = {};
  for (const c of calls) out[c.kind] = (out[c.kind] ?? 0) + 1;
  return out;
}

async function jobs(ids: string[]) {
  return sql<
    {
      id: string;
      connection_id: string;
      status: string;
      attempts: number;
      created_at: Date;
      started_at: Date | null;
      finished_at: Date | null;
      stats: Record<string, unknown>;
      worker_id: string | null;
    }[]
  >`select id, connection_id, status, attempts, created_at, started_at, finished_at, stats,
           locked_by as worker_id
      from public.sync_jobs where id = any(${ids}::uuid[])`;
}

async function results(id: string) {
  const [row] = await sql<{ stats: Record<string, unknown> }[]>`
    select stats from public.sync_jobs where id = ${id}`;
  return (row?.stats ?? {}) as Record<string, unknown>;
}

async function capabilityOf(c: SeededConnection, cap: string) {
  const { data } = await db
    .from("cloud_connections")
    .select("capabilities")
    .eq("id", c.connectionId)
    .single();
  return (data?.capabilities as Record<string, { status?: string; message?: string }>)?.[cap];
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : null;
};

async function queueAll(keys: string[], trigger: "manual" | "scheduled" = "scheduled") {
  const ids: string[] = [];
  for (const k of keys) ids.push(await queueJob(conn(k), "full", trigger, 5));
  return ids;
}

beforeAll(async () => {
  await sql`update public.sync_jobs set status = 'cancelled' where status in ('queued','running')`;
  await sql`delete from private.provider_quota_waits`;
  mock = startMockAzure();
  mockUrl = `http://127.0.0.1:${await mock.ready}`;
  control = mockControl(mockUrl);
  for (const o of SCALE_ORGANIZATIONS) {
    const owner = await createTestUser(`scale-${o.key}-owner`);
    owners.set(o.key, owner);
    const id = await createOrg(owner, o.name);
    for (const c of o.connections) {
      const client = await db
        .from("clients")
        .insert({ organization_id: id, name: c.client })
        .select("id")
        .single();
      if (client.error) throw client.error;
      const row = await db
        .from("cloud_connections")
        .insert({
          organization_id: id,
          client_id: client.data.id,
          provider: "azure",
          display_name: `${c.key.toUpperCase()} connection`,
          auth_method: "service_principal",
          new_subscriptions: "include",
          external_tenant_id: c.tenantId,
          application_id: c.appId,
          status: "active",
        })
        .select("id")
        .single();
      if (row.error) throw row.error;
      const sealed = sealCredential(row.data.id, { type: "client_secret", clientSecret: c.secret });
      await sql`insert into private.cloud_credentials
                  (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
                values (${row.data.id}, ${id}, ${sealed.keyVersion}, ${sealed.iv},
                        ${sealed.authTag}, ${sealed.ciphertext})`;
      // A shared principal sees the subscriptions of every connection that uses it; each
      // connection monitors its own (the others are deselected, as a user would).
      const others = SCALE_ORGANIZATIONS.flatMap((x) => x.connections).filter(
        (x) => x.key !== c.key && c.principal && x.principal === c.principal,
      );
      for (const s of others.flatMap((x) => x.subscriptions))
        await sql`insert into public.cloud_subscriptions
                    (organization_id, client_id, connection_id, provider, external_id,
                     display_name, is_selected, choice)
                  values (${id}, ${client.data.id}, ${row.data.id}, 'azure', ${s.id},
                          ${s.name}, false, 'person')`;
      seeded.push({
        fixture: c,
        orgKey: o.key,
        orgId: id,
        clientId: client.data.id,
        connectionId: row.data.id,
      });
    }
  }
  restricted = await createTestUser("scale-s01-restricted");
  await addMember(orgId("s01"), restricted, "cloud_engineer", "restricted", [
    conn("s01c1").clientId,
  ]);
  note("fixture", {
    organizations: SCALE_ORGANIZATIONS.length,
    connections: seeded.length,
    subscriptions: seeded.reduce((n, c) => n + c.fixture.subscriptions.length, 0),
    resources: seeded.reduce((n, c) => n + resourcesOf(c.fixture), 0),
    workers: WORKERS,
  });
}, 600_000);

afterAll(async () => {
  writeFileSync("/tmp/cloudledger-isolated-scale.json", JSON.stringify(EVIDENCE, null, 2));
  await sql`update public.sync_jobs set status = 'cancelled'
             where status = 'queued' and organization_id = any(${scaleOrgIds()}::uuid[])`;
  await sql`delete from private.provider_quota_waits`;
  await mock?.close();
  await sql.end();
});

describe("SC: 10 organizations, 20 connections, 50 subscriptions, 6 Workers", () => {
  it("SC-1 a concurrent Full Sync of every connection completes, read-only, in its own tenant", async () => {
    expect(seeded).toHaveLength(20);
    expect(seeded.reduce((n, c) => n + c.fixture.subscriptions.length, 0)).toBe(50);
    await control.reset();
    await control.scenario({ latencyMs: 5 });
    const started = Date.now();
    const ids = await queueAll(seeded.map((c) => c.fixture.key));
    const run = await runWorkers(WORKERS, mockUrl);
    const wall = Date.now() - started;
    expect(run.codes).toEqual(Array(WORKERS).fill(0));
    const rows = await jobs(ids);
    expect(rows.map((r) => r.status)).toEqual(Array(20).fill("succeeded"));
    expect(new Set(run.jobs.map((j) => j.jobId)).size).toBe(20);
    for (const c of seeded)
      for (const cap of C2_C6)
        expect([c.fixture.key, cap, (await capabilityOf(c, cap))?.status]).toEqual([
          c.fixture.key,
          cap,
          "available",
        ]);

    const calls = await control.calls();
    expect(calls.filter((c) => c.crossTenant)).toEqual([]);
    expect(calls.filter((c) => c.kind === "unknown")).toEqual([]);
    expect(calls.filter((c) => c.method !== "GET" && c.method !== "POST")).toEqual([]);
    // Resource Graph paging: the large client's inventory needs a second page.
    const inventoryPages = calls.filter((c) => c.kind === "inventory" && (c.page ?? 0) > 0);
    expect(inventoryPages.length).toBeGreaterThanOrEqual(1);
    expect(perKind(calls).forecast).toBe(50);

    const durations = rows.map((r) => r.finished_at!.getTime() - r.started_at!.getTime());
    const queueWaits = rows.map((r) => r.started_at!.getTime() - r.created_at.getTime());
    const requests = rows.map((r) => Number(r.stats.api_requests ?? 0));
    const perCapability: Record<string, number> = {};
    for (const r of rows)
      for (const [k, v] of Object.entries(r.stats))
        if (k.startsWith("requests_"))
          perCapability[k.slice(9)] = (perCapability[k.slice(9)] ?? 0) + Number(v);
    const large = rows.find((r) => r.connection_id === conn("s01c1").connectionId)!;
    note("SC-1", {
      wallMs: wall,
      jobs: rows.length,
      workersUsed: new Set(run.jobs.map((j) => j.workerId)).size,
      jobMs: { p50: pct(durations, 50), p95: pct(durations, 95), max: Math.max(...durations) },
      queueWaitMs: {
        p50: pct(queueWaits, 50),
        p95: pct(queueWaits, 95),
        max: Math.max(...queueWaits),
      },
      requestsPerJob: { min: Math.min(...requests), max: Math.max(...requests) },
      requestsTotal: calls.filter((c) => c.kind !== "token").length,
      tokenRequests: calls.filter((c) => c.kind === "token").length,
      requestsPerKind: perKind(calls),
      requestsPerCapability: perCapability,
      largeClient: {
        resources: resourcesOf(conn("s01c1").fixture),
        jobMs: large.finished_at!.getTime() - large.started_at!.getTime(),
        inventoryPages: inventoryPages.length + 1,
        stats: Object.fromEntries(
          Object.entries(large.stats).filter(
            ([k]) => k.startsWith("requests_") || k.startsWith("ms_"),
          ),
        ),
      },
      retriesSleptMs: { count: run.waits.length, total: run.waits.reduce((a, b) => a + b, 0) },
      peakMemoryPerWorker: run.peaks,
    });
  }, 900_000);

  it("SC-2 every organization holds exactly its own data; restricted access stays within its client", async () => {
    const own = new Map(seeded.map((c) => [c.orgId, new Set<string>()]));
    for (const c of seeded) for (const s of c.fixture.subscriptions) own.get(c.orgId)!.add(s.id);
    const leaks: string[] = [];
    for (const table of [
      "resources",
      "cost_records",
      "provider_records",
      "cost_forecasts",
      "monitor_alerts",
      "security_findings",
      "recommendations",
    ]) {
      const rows = await sql.unsafe<{ org: string; j: string }[]>(
        `select organization_id::text as org, row_to_json(x)::text as j from public.${table} x
          where organization_id = any($1::uuid[])`,
        [scaleOrgIds()],
      );
      for (const r of rows)
        for (const c of seeded)
          if (c.orgId !== r.org)
            for (const s of c.fixture.subscriptions)
              if (!own.get(r.org)!.has(s.id) && r.j.includes(s.id)) leaks.push(`${table}:${s.key}`);
    }
    expect([...new Set(leaks)]).toEqual([]);
    for (const c of seeded) {
      const selected = await sql<{ external_id: string }[]>`
        select external_id from public.cloud_subscriptions
         where connection_id = ${c.connectionId} and is_selected`;
      expect(selected.map((s) => s.external_id).sort()).toEqual(
        c.fixture.subscriptions.map((s) => s.id).sort(),
      );
      const [n] = await sql<{ n: number }[]>`
        select count(*)::int as n from public.resources where client_id = ${c.clientId}`;
      expect([c.fixture.key, n!.n]).toEqual([c.fixture.key, resourcesOf(c.fixture)]);
    }
    // Through users' own sessions (RLS).
    const s01 = owners.get("s01")!;
    const s02 = owners.get("s02")!;
    const fromS02 = await s02.client
      .from("provider_records")
      .select("id")
      .eq("organization_id", orgId("s01"));
    expect(fromS02.data ?? []).toEqual([]);
    const r = await restricted.client.from("provider_records").select("client_id");
    expect(r.error).toBeNull();
    expect(new Set((r.data ?? []).map((x) => x.client_id))).toEqual(
      new Set([conn("s01c1").clientId]),
    );
    const ra = await restricted.client.from("monitor_alerts").select("client_id");
    expect(new Set((ra.data ?? []).map((x) => x.client_id))).toEqual(
      new Set([conn("s01c1").clientId]),
    );
    const rf = await restricted.client.from("cost_forecasts").select("client_id");
    expect(new Set((rf.data ?? []).map((x) => x.client_id))).toEqual(
      new Set([conn("s01c1").clientId]),
    );
    const own01 = await s01.client.from("provider_records").select("organization_id");
    expect(new Set((own01.data ?? []).map((x) => x.organization_id))).toEqual(
      new Set([orgId("s01")]),
    );
  }, 300_000);

  it("SC-3 a repeated Full Sync is idempotent and reads no forecast the same day", async () => {
    const count = async () =>
      (
        await sql<{ t: string; n: number }[]>`
          select 'resources' t, count(*)::int n from public.resources
           where organization_id = any(${scaleOrgIds()}::uuid[]) and deleted_at is null
          union all select 'records', count(*)::int from public.provider_records
           where organization_id = any(${scaleOrgIds()}::uuid[]) and not_returned_since is null
          union all select 'forecasts', count(*)::int from public.cost_forecasts
           where organization_id = any(${scaleOrgIds()}::uuid[])
          union all select 'alerts', count(*)::int from public.monitor_alerts
           where organization_id = any(${scaleOrgIds()}::uuid[])
          union all select 'costs', count(*)::int from public.cost_records
           where organization_id = any(${scaleOrgIds()}::uuid[])`
      ).map((r) => [r.t, r.n]);
    const before = await count();
    await control.reset();
    const started = Date.now();
    const ids = await queueAll(seeded.map((c) => c.fixture.key));
    const run = await runWorkers(WORKERS, mockUrl);
    expect(run.codes).toEqual(Array(WORKERS).fill(0));
    const rows = await jobs(ids);
    expect(rows.map((r) => r.status)).toEqual(Array(20).fill("succeeded"));
    const calls = await control.calls();
    expect(perKind(calls).forecast ?? 0).toBe(0);
    expect(await count()).toEqual(before);
    note("SC-3", { wallMs: Date.now() - started, before, requestsPerKind: perKind(calls) });
  }, 900_000);

  it("SC-4 quota waits follow Microsoft's scopes: Resource Graph per principal, Cost Management per tenant", async () => {
    await sql`delete from private.provider_quota_waits`;
    await nextDay();
    await control.reset();
    await control.scenario({
      faults: {
        "s03c1s1:costs": { status: 429, code: "TooManyRequests", retryAfterSeconds: 900 },
        "s01c3s1:inventory": { status: 429, code: "RateLimiting", retryAfterSeconds: 900 },
      },
    });
    const first = await queueAll(["s03c1", "s01c3"], "manual");
    const r1 = await runWorkers(1, mockUrl);
    expect(r1.codes).toEqual([0]);
    const firstResults = Object.fromEntries(r1.jobs.map((j) => [j.jobId, j.results]));
    expect(firstResults[first[0]!]?.costs).not.toBe("succeeded");
    expect(firstResults[first[1]!]?.inventory).not.toBe("succeeded");
    // IV-01: after its 429 the connection's other Resource Graph sources wait in the same run;
    // ARM and Cost Management reads continue.
    for (const cap of ["policy", "change_history", "monitor_alerts", "backup_items", "maintenance"])
      expect([cap, firstResults[first[1]!]?.[cap]]).toEqual([cap, "skipped"]);
    expect(firstResults[first[1]!]?.locks).toBe("succeeded");
    expect(firstResults[first[1]!]?.costs).toBe("succeeded");
    const waits = await sql<{ scope: string; n: number }[]>`
      select scope, count(*)::int n from private.provider_quota_waits group by scope order by scope`;
    expect(waits.map((w) => w.scope)).toEqual(["cost_management", "resource_graph"]);

    const second = await queueAll(["s03c2", "s01c4", "s01c1", "s02c1"], "manual");
    const r2 = await runWorkers(2, mockUrl);
    expect(r2.codes).toEqual([0, 0]);
    const by = Object.fromEntries(r2.jobs.map((j) => [j.jobId, j.results ?? {}]));
    const [s03c2, s01c4, s01c1, s02c1] = second.map((id) => by[id]!);
    // Same tenant, other application: Cost Management (per tenant) waits; Resource Graph reads.
    expect(s03c2.costs).toBe("skipped");
    expect(s03c2.cost_forecast).toBe("skipped");
    expect(s03c2.inventory).toBe("succeeded");
    // The reason is in the job's log; the capability keeps its last-known state.
    const logged = await sql<{ message: string }[]>`
      select message from public.sync_job_events
       where job_id = ${second[0]!} and message like 'costs:%'`;
    expect(logged.map((l) => l.message).join(" ")).toMatch(/same Microsoft Entra tenant/);
    // Same principal (P1): Resource Graph waits; Cost Management of another tenant reads.
    expect(s01c4.inventory).toBe("skipped");
    expect(s01c4.costs).toBe("succeeded");
    expect(s01c4.cost_forecast).toBe("succeeded");
    // Unrelated principals and tenants are not held.
    for (const r of [s01c1, s02c1]) {
      expect(r.inventory).toBe("succeeded");
      expect(r.costs).toBe("succeeded");
      expect(r.cost_forecast).toBe("succeeded");
    }
    const calls = await control.calls();
    const tenantOf = (k: string) => principalOf(conn(k).fixture);
    expect(
      calls.filter(
        (c) => c.tenant === tenantOf("s03c2") && (c.kind === "costs" || c.kind === "forecast"),
      ),
    ).toEqual([]);

    // CX-C2C6-01: a 5xx with a retry delay is not the principal's quota. It is not shared, so
    // the connection's other sources and the other connection of the same principal still read.
    await sql`delete from private.provider_quota_waits`;
    await sql`update public.cloud_connections
                 set capabilities = (select jsonb_object_agg(k, v - 'waitUntil' - 'throttled')
                                       from jsonb_each(capabilities) e(k, v))
               where id = ${conn("s01c3").connectionId}`;
    await control.reset();
    await control.scenario({
      faults: {
        "s01c3s1:inventory": { status: 503, code: "ServiceUnavailable", retryAfterSeconds: 900 },
      },
    });
    const [failing] = await queueAll(["s01c3"], "manual");
    const r3 = await runWorkers(1, mockUrl);
    const s01c3 = r3.jobs.find((j) => j.jobId === failing)?.results ?? {};
    expect(s01c3.inventory).toBe("failed");
    expect(s01c3.policy).toBe("succeeded");
    expect(s01c3.change_history).toBe("succeeded");
    const afterServerError = await sql<{ scope: string }[]>`
      select scope from private.provider_quota_waits`;
    expect(afterServerError.map((w) => w.scope)).toEqual([]);
    const [sibling] = await queueAll(["s01c4"], "manual");
    const r4 = await runWorkers(1, mockUrl);
    const siblingResults = r4.jobs.find((j) => j.jobId === sibling)?.results ?? {};
    expect(siblingResults.inventory).toBe("succeeded");
    expect(siblingResults.policy).toBe("succeeded");

    note("SC-4", {
      serverError: { s01c3, s01c4: siblingResults, waitsRecorded: afterServerError },
      firstRun: r1.jobs.map((j) => ({ results: j.results })),
      sharedQuotaSkips: await Promise.all(
        second.map(async (id) => (await results(id)).shared_quota_skips ?? 0),
      ),
      results: { s03c2, s01c4, s01c1, s02c1 },
      waitsRecorded: waits,
    });
  }, 900_000);

  it("SC-5 forecast recovery: a failed or skipped read is retried; a successful one is reused that day", async () => {
    await sql`delete from private.provider_quota_waits`;
    await control.reset();
    // s03c1's forecast was skipped during the wait: once the wait is over it is read. The
    // 900-second wait Azure asked for is ended by moving it into the past (time passing).
    await sql`update public.cloud_connections
                 set capabilities = (select jsonb_object_agg(k, v - 'waitUntil')
                                       from jsonb_each(capabilities) e(k, v))
               where id = ${conn("s03c1").connectionId}`;
    const [a] = await queueAll(["s03c1"], "manual");
    let run = await runWorkers(1, mockUrl);
    expect(run.jobs.find((j) => j.jobId === a)?.results?.cost_forecast).toBe("succeeded");
    expect(perKind(await control.calls()).forecast).toBe(3);
    expect((await capabilityOf(conn("s03c1"), "cost_forecast"))?.status).toBe("available");

    // A 500 on one subscription: actual costs and the other subscriptions' forecasts are kept.
    await nextDay();
    await control.reset();
    await control.scenario({
      faults: { "s04c1s1:forecast": { status: 500, code: "InternalServerError" } },
    });
    const [b] = await queueAll(["s04c1"], "manual");
    run = await runWorkers(1, mockUrl);
    const failed = run.jobs.find((j) => j.jobId === b)!.results!;
    expect(failed.cost_forecast).not.toBe("succeeded");
    expect(failed.costs).toBe("succeeded");
    const kept = await sql<{ n: number }[]>`
      select count(*)::int n from public.cost_forecasts where client_id = ${conn("s04c1").clientId}`;
    expect(kept[0]!.n).toBeGreaterThan(0);

    // Recovery the same day: only the subscription not read today is requested again.
    await control.reset();
    const [c] = await queueAll(["s04c1"], "manual");
    run = await runWorkers(1, mockUrl);
    expect(run.jobs.find((j) => j.jobId === c)?.results?.cost_forecast).toBe("succeeded");
    const forecastCalls = (await control.calls()).filter((x) => x.kind === "forecast");
    expect(forecastCalls.map((x) => x.subscriptions)).toEqual([
      [conn("s04c1").fixture.subscriptions[0]!.id],
    ]);
    expect((await capabilityOf(conn("s04c1"), "cost_forecast"))?.status).toBe("available");

    // Reused: no further forecast call that day.
    await control.reset();
    await queueAll(["s04c1"], "manual");
    await runWorkers(1, mockUrl);
    expect(perKind(await control.calls()).forecast ?? 0).toBe(0);
    note("SC-5", { recovered: ["s03c1 after wait", "s04c1 after 500"] });
  }, 600_000);
  // PL-02: the controlled Full Sync command as a process (preflight and refusals: no Azure
  // request at all) and the same command's run against the mock (one sole connection, s10c1),
  // with every other queued job fingerprinted before and after.
  it("SC-6 the controlled Full Sync command runs exactly the authorized job; the queue is unchanged", async () => {
    await sql`delete from private.provider_quota_waits`;
    await control.reset();
    const target = await queueJob(conn("s10c1"), "full", "manual", 2);
    const unrelated = await queueJob(conn("s08c1"), "full", "scheduled", 5);
    const snapshot = async (id: string) =>
      (
        await sql`select status, attempts, run_after, claim_generation from public.sync_jobs
                  where id = ${id}`
      )[0];
    const unrelatedBefore = await snapshot(unrelated);
    const cli = (...args: string[]) =>
      spawnSync(
        "pnpm",
        ["exec", "tsx", "--conditions=react-server", "scripts/controlled-sync.ts", ...args],
        { env: process.env, encoding: "utf8" },
      );
    const c = conn("s10c1").connectionId;
    const pre = cli("--connection", c, "--job", target, "--preflight");
    expect(pre.status, pre.stderr).toBe(0);
    expect(pre.stdout).toMatch(/preflight passed: nothing was claimed, run or changed/);
    const wrongJob = cli("--connection", c, "--job", unrelated);
    expect(wrongJob.status).toBe(2);
    expect(wrongJob.stderr).toMatch(/another connection/);
    const badArgs = cli("--connection", c);
    expect(badArgs.status).toBe(2);
    // Shared organization: s09 has two connections, so scoped mode refuses it.
    const shared = cli("--connection", conn("s09c1").connectionId, "--job", target);
    expect(shared.status).toBe(2);
    expect(await control.calls()).toHaveLength(0);
    expect(await snapshot(target)).toMatchObject({ status: "queued", attempts: 0 });

    const readerFactory = createAzureReaderFactory({
      tokenProvider: mockEntraTokenProvider(mockUrl),
      transport: { fetch: loopbackArmFetch(mockUrl), sleep: async () => {} },
    });
    const report = await runControlledSync({
      db,
      sql,
      leaseClient,
      workerId: "iso-controlled",
      readerFactory,
      args: { connectionId: c, jobId: target, preflight: false },
    });
    expect(report.run).toMatchObject({
      recorded: true,
      status: "succeeded",
      queueUnchanged: true,
      followUpJobs: 0,
    });
    expect(await snapshot(unrelated)).toEqual(unrelatedBefore);
    const calls = await control.calls();
    const own = SCALE_ORGANIZATIONS.find((o) => o.key === "s10")!.connections[0]!;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((x) => x.method === "GET" || x.method === "POST")).toBe(true);
    expect(calls.filter((x) => x.crossTenant)).toEqual([]);
    expect(
      calls
        .flatMap((x) => x.subscriptions)
        .every((sid) => own.subscriptions.some((s) => s.id === sid)),
    ).toBe(true);
    // The command's own run as a process, with the production reader. The runner has no route
    // out, so every Azure read fails: the command claims only its job, records the failure,
    // keeps the stored data, queues no follow-up and leaves the rest of the queue as it was.
    const stored = async () =>
      (
        await sql<{ n: number }[]>`select count(*)::int n from public.resources
                                    where connection_id = ${c} and deleted_at is null`
      )[0]!.n;
    const storedBefore = await stored();
    expect(storedBefore).toBeGreaterThan(0);
    const offlineJob = await queueJob(conn("s10c1"), "full", "manual", 2);
    expect(offlineJob).not.toBe(target);
    const offline = cli("--connection", c, "--job", offlineJob);
    expect(offline.status, `${offline.stdout}\n${offline.stderr}`).toBe(0);
    expect(offline.stdout).toMatch(/job finished: failed/);
    expect(offline.stdout).toMatch(/queued follow-up jobs: 0/);
    expect(offline.stdout).toMatch(/queue unchanged/);
    expect(await snapshot(offlineJob)).toMatchObject({ status: "failed", attempts: 1 });
    expect(await snapshot(unrelated)).toEqual(unrelatedBefore);
    expect(await stored()).toBe(storedBefore);
    const again = cli("--connection", c, "--job", offlineJob);
    expect(again.status).toBe(2);

    note("SC-6", {
      preflightExit: pre.status,
      processRun: { exit: offline.status, rerunExit: again.status, output: offline.stdout },
      refusals: [wrongJob.status, badArgs.status, shared.status],
      run: report.run,
      requests: calls.length,
    });
  }, 600_000);
});
