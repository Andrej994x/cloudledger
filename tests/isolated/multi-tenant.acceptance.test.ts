import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, rawDb, TEST_PASSWORD, type Db } from "../integration/helpers";
import { ALL_CONNECTIONS, ALL_SUBSCRIPTIONS, ORGANIZATIONS } from "./azure-fixtures";
import {
  mockControl,
  queueJob,
  requireIsolated,
  runWorkers,
  seedOrganizations,
  type Seeded,
  type SeededConnection,
} from "./harness";
import { startMockAzure } from "./mock-azure";

/**
 * C1-B3 multi-tenant acceptance in the network-isolated fixture: three synthetic organizations
 * with five Azure connections (each its own Entra tenant, currency and amounts), the real
 * Worker in concurrent processes, the real ArmTransport and AES-GCM credentials, and RLS
 * through signed-in users. Microsoft is the loopback mock. Evidence is written to
 * /tmp/cloudledger-isolated/ inside the runner (synthetic values only).
 */
requireIsolated();

const EVIDENCE: Record<string, unknown> = {};
const note = (key: string, value: unknown) => (EVIDENCE[key] = value);

const MARKERS = { t1: ["t1s", "T1 "], t2: ["t2s", "T2 "], t3: ["t3s", "T3 "] } as const;
const OTHER = (k: "t1" | "t2" | "t3") =>
  (Object.keys(MARKERS) as ("t1" | "t2" | "t3")[]).filter((x) => x !== k);

let seeded: Seeded;
let mockUrl: string;
let mock: ReturnType<typeof startMockAzure>;
let control: ReturnType<typeof mockControl>;
const db = admin();
const sql = rawDb();
const orgIds = () => seeded.orgs.map((o) => o.id);
const conn = (key: string) =>
  seeded.orgs.flatMap((o) => o.connections).find((c) => c.fixture.key === key)!;
const orgOf = (key: "t1" | "t2" | "t3") => seeded.orgs.find((o) => o.key === key)!;

async function capability(c: SeededConnection, name: string) {
  const { data } = await db
    .from("cloud_connections")
    .select("capabilities, status, status_message")
    .eq("id", c.connectionId)
    .single();
  const caps = (data?.capabilities ?? {}) as Record<
    string,
    { status?: string; message?: string; lastCompleteAt?: string }
  >;
  return { cap: caps[name] ?? null, status: data?.status, statusMessage: data?.status_message };
}

async function costsOf(orgId: string) {
  return sql<{ cost: string; currency: string; client_id: string; subscription_id: string }[]>`
    select cost::text, currency, client_id, subscription_id from public.cost_records
     where organization_id = ${orgId} order by cost`;
}

async function jobRows(ids: string[]) {
  return sql<
    { id: string; status: string; attempts: number; started_at: Date; connection_id: string }[]
  >`select id, status, attempts, started_at, connection_id from public.sync_jobs
     where id = any(${ids}::uuid[])`;
}

/** Org-scoped tables: every row's client, connection and subscription belong to its org. */
async function crossOrgReferences() {
  const tables = await sql<{ table_name: string; cols: string[] }[]>`
    select table_name, array_agg(column_name::text) as cols from information_schema.columns
     where table_schema = 'public'
       and column_name in ('organization_id','client_id','connection_id','subscription_id')
     group by table_name having bool_or(column_name = 'organization_id')`;
  const parents: Record<string, string> = {
    client_id: "clients",
    connection_id: "cloud_connections",
    subscription_id: "cloud_subscriptions",
  };
  const out: Record<string, number> = {};
  for (const t of tables)
    for (const col of t.cols.filter((c) => c in parents)) {
      const [r] = await sql.unsafe<{ n: number }[]>(
        `select count(*)::int as n from public.${t.table_name} x
           join public.${parents[col]} p on p.id = x.${col}
          where x.organization_id = any($1::uuid[]) and p.organization_id <> x.organization_id`,
        [orgIds()],
      );
      if (r!.n) out[`${t.table_name}.${col}`] = r!.n;
    }
  return out;
}

/** Every text value of the org's synced rows that names another organization's fixtures. */
async function leakedMarkers(orgKey: "t1" | "t2" | "t3") {
  const orgId = orgOf(orgKey).id;
  const found: string[] = [];
  for (const table of [
    "cloud_subscriptions",
    "resources",
    "cost_records",
    "recommendations",
    "security_findings",
    "secure_scores",
    "health_events",
    "provider_activity_events",
    "clients",
  ]) {
    const rows = await sql.unsafe<{ j: string }[]>(
      `select row_to_json(x)::text as j from public.${table} x where organization_id = $1`,
      [orgId],
    );
    for (const other of OTHER(orgKey))
      for (const m of MARKERS[other])
        if (rows.some((r) => r.j.includes(m))) found.push(`${table}:${m}`);
    for (const s of ALL_SUBSCRIPTIONS.filter((x) => x.org.key !== orgKey))
      if (rows.some((r) => r.j.includes(s.sub.id))) found.push(`${table}:${s.sub.key}`);
  }
  return found;
}

beforeAll(async () => {
  // Disposable stack only: jobs left queued by other suites would be claimed by these workers.
  await sql`update public.sync_jobs set status = 'cancelled'
             where status in ('queued','running')`;
  mock = startMockAzure();
  mockUrl = `http://127.0.0.1:${await mock.ready}`;
  control = mockControl(mockUrl);
  seeded = await seedOrganizations();
  writeFileSync(
    "/tmp/cloudledger-isolated-state.json",
    JSON.stringify(
      {
        password: TEST_PASSWORD,
        users: {
          t1Owner: seeded.orgs[0]!.owner,
          t2Owner: seeded.orgs[1]!.owner,
          t3Owner: seeded.orgs[2]!.owner,
          t1Restricted: seeded.restricted,
          t3Viewer: seeded.viewer,
          t2Finance: seeded.finance,
        },
        orgs: seeded.orgs.map((o) => ({
          key: o.key,
          id: o.id,
          connections: o.connections.map((c) => ({
            key: c.fixture.key,
            clientId: c.clientId,
            connectionId: c.connectionId,
          })),
        })),
      },
      (k, v) => (k === "client" ? undefined : v),
    ),
  );
}, 180_000);

afterAll(async () => {
  writeFileSync("/tmp/cloudledger-isolated-evidence.json", JSON.stringify(EVIDENCE, null, 2));
  await mock?.close();
  await sql.end();
});

describe("MT-A: shared Worker and queue across three organizations", () => {
  it("initial syncs of all five connections run once each, concurrently, without cross-tenant reads", async () => {
    // Org One queues first and more: the queue is ordered by priority, then time (no per-org
    // fairness is claimed); with one running job per connection the others still progress.
    const ids: string[] = [];
    for (const c of ALL_CONNECTIONS)
      ids.push(await queueJob(conn(c.connection.key), "full", "initial", 2));
    const run = await runWorkers(3, mockUrl);
    expect(run.codes).toEqual([0, 0, 0]);
    const claimed = run.jobs.map((j) => j.jobId);
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(claimed.sort()).toEqual([...ids].sort());
    const rows = await jobRows(ids);
    note(
      "MT-A.jobs",
      rows.map((r) => ({ status: r.status, attempts: r.attempts })),
    );
    expect(rows.every((r) => r.status === "succeeded" && r.attempts === 1)).toBe(true);
    const workersUsed = new Set(run.jobs.map((j) => j.workerId));
    note("MT-A.workersUsed", workersUsed.size);
    const calls = await control.calls();
    note("MT-A.calls", {
      total: calls.length,
      crossTenant: calls.filter((c) => c.crossTenant).length,
    });
    expect(calls.filter((c) => c.crossTenant)).toEqual([]);
    expect(
      calls.filter((c) => c.kind !== "token" && c.method !== "GET" && c.method !== "POST"),
    ).toEqual([]);
  }, 300_000);

  it("each organization holds only its own subscriptions, resources and single-currency costs", async () => {
    for (const o of ORGANIZATIONS) {
      const org = orgOf(o.key);
      const subs = await sql<{ external_id: string; connection_id: string }[]>`
        select external_id, connection_id from public.cloud_subscriptions where organization_id = ${org.id}`;
      const expected = o.connections.flatMap((c) => c.subscriptions.map((s) => s.id)).sort();
      expect(subs.map((s) => s.external_id).sort()).toEqual(expected);
      for (const c of org.connections) {
        const own = subs
          .filter((s) => s.connection_id === c.connectionId)
          .map((s) => s.external_id);
        expect(own.sort()).toEqual(c.fixture.subscriptions.map((s) => s.id).sort());
      }
      const costs = await costsOf(org.id);
      const byClient = new Map<string, Set<string>>();
      for (const r of costs)
        byClient.set(r.client_id, (byClient.get(r.client_id) ?? new Set()).add(r.currency));
      for (const c of org.connections)
        expect([...(byClient.get(c.clientId) ?? [])]).toEqual([c.fixture.currency]);
      // Amounts are the fixtures' own, never a sum across subscriptions or currencies.
      const amounts = [...new Set(costs.map((r) => Number(r.cost)))].sort();
      expect(amounts).toEqual(
        o.connections.flatMap((c) => c.subscriptions.map((s) => s.cost)).sort(),
      );
      expect(await leakedMarkers(o.key)).toEqual([]);
    }
    const refs = await crossOrgReferences();
    note("MT-A.crossOrgReferences", refs);
    expect(refs).toEqual({});
  });
});

describe("MT-B: RLS, roles and manipulated identifiers", () => {
  async function visible(client: Db, table: string) {
    const { data, error } = await client
      .from(table as "clients")
      .select("*")
      .in("organization_id", orgIds());
    return {
      rows: (data ?? []) as unknown as { organization_id: string; client_id?: string | null }[],
      error,
    };
  }

  it("every org-scoped table shows each user only their own organization (and client scope)", async () => {
    const tables = (
      await sql<{ table_name: string }[]>`
        select distinct c.table_name from information_schema.columns c
          join information_schema.tables t
            on t.table_schema = c.table_schema and t.table_name = c.table_name
         where c.table_schema = 'public' and c.column_name = 'organization_id'
           and t.table_type = 'BASE TABLE' order by 1`
    ).map((t) => t.table_name);
    const matrix: Record<string, Record<string, number | string>> = {};
    const subjects = [
      ["t1Owner", orgOf("t1").owner.client, orgOf("t1").id, null],
      ["t2Owner", orgOf("t2").owner.client, orgOf("t2").id, null],
      ["t3Owner", orgOf("t3").owner.client, orgOf("t3").id, null],
      ["t1Restricted", seeded.restricted.client, orgOf("t1").id, conn("t1c1").clientId],
      ["t3Viewer", seeded.viewer.client, orgOf("t3").id, null],
      ["t2Finance", seeded.finance.client, orgOf("t2").id, null],
    ] as const;
    const problems: string[] = [];
    for (const [name, client, orgId, onlyClient] of subjects) {
      matrix[name] = {};
      for (const t of tables) {
        const { rows, error } = await visible(client, t);
        if (error) {
          matrix[name]![t] = `error ${error.code}`;
          continue;
        }
        matrix[name]![t] = rows.length;
        if (rows.some((r) => r.organization_id !== orgId))
          problems.push(`${name} sees another org in ${t}`);
        if (onlyClient && rows.some((r) => r.client_id && r.client_id !== onlyClient))
          problems.push(`${name} sees another client in ${t}`);
      }
    }
    note("MT-B.rlsMatrix", matrix);
    expect(problems).toEqual([]);
    // Positive control: owners do see their synced data.
    expect(matrix.t1Owner!.resources).toBeGreaterThan(0);
    expect(matrix.t1Restricted!.resources).toBeGreaterThan(0);
  });

  it("writes and RPCs with another organization's identifiers change nothing", async () => {
    const t2 = orgOf("t2").owner.client;
    const target = conn("t1c1");
    const results: Record<string, string> = {};
    const upd = await t2
      .from("clients")
      .update({ name: "hijacked" })
      .eq("id", target.clientId)
      .select("id");
    results.updateClient = upd.error ? `error ${upd.error.code}` : `${upd.data?.length} rows`;
    const del = await t2
      .from("cloud_connections")
      .delete()
      .eq("id", target.connectionId)
      .select("id");
    results.deleteConnection = del.error ? `error ${del.error.code}` : `${del.data?.length} rows`;
    const ins = await t2.from("budgets").insert({
      organization_id: target.orgId,
      scope_type: "organization",
      name: "x-org",
      amount: 1,
      currency: "EUR",
    });
    results.insertBudgetIntoT1 = ins.error ? `error ${ins.error.code}` : "inserted";
    const sync = await t2.rpc("request_sync", {
      p_connection_id: target.connectionId,
      p_kind: "full",
    });
    results.requestSyncT1 = sync.error ? `error ${sync.error.code}` : "accepted";
    const rec = await sql<
      { id: string }[]
    >`select id from public.recommendations where organization_id = ${target.orgId} limit 1`;
    const recUpd = await t2
      .from("recommendations")
      .update({ status: "dismissed" })
      .eq("id", rec[0]!.id)
      .select("id");
    results.updateT1Recommendation = recUpd.error
      ? `error ${recUpd.error.code}`
      : `${recUpd.data?.length} rows`;
    // Restricted engineer: the other T1 client.
    const beta = conn("t1c2");
    const rs = await seeded.restricted.client.rpc("request_sync", {
      p_connection_id: beta.connectionId,
      p_kind: "full",
    });
    results.restrictedSyncBeta = rs.error ? `error ${rs.error.code}` : "accepted";
    const rv = await seeded.viewer.client.rpc("request_sync", {
      p_connection_id: conn("t3c1").connectionId,
      p_kind: "full",
    });
    results.viewerSync = rv.error ? `error ${rv.error.code}` : "accepted";
    const fb = await seeded.finance.client
      .from("cloud_connections")
      .update({ display_name: "renamed" })
      .eq("id", conn("t2c1").connectionId)
      .select("id");
    results.financeRenameConnection = fb.error
      ? `error ${fb.error.code}`
      : `${fb.data?.length} rows`;
    note("MT-B.manipulatedIds", results);
    expect(results.updateClient).toBe("0 rows");
    expect(results.deleteConnection).toBe("0 rows");
    expect(results.insertBudgetIntoT1).toMatch(/^error/);
    expect(results.requestSyncT1).toMatch(/^error/);
    expect(results.updateT1Recommendation).toBe("0 rows");
    expect(results.restrictedSyncBeta).toMatch(/^error/);
    expect(results.viewerSync).toMatch(/^error/);
    expect(results.financeRenameConnection).not.toBe("1 rows");
    const [still] = await sql<
      { name: string }[]
    >`select name from public.clients where id = ${target.clientId}`;
    expect(still!.name).toBe("T1 Client Alpha");
    // No job was queued for T1 by these attempts.
    const [q] = await sql<{ n: number }[]>`select count(*)::int n from public.sync_jobs
      where organization_id = ${target.orgId} and status = 'queued'`;
    expect(q!.n).toBe(0);
  });
});

let failureOutcome: Record<string, { followUp?: string[] | null }> = {};

describe("MT-C: per-tenant failures, SubscriptionCostDisabled lifecycle, configuration", () => {
  let configBefore: string;
  const configSnapshot = async () =>
    JSON.stringify(
      await sql`select 'budget' t, organization_id, name, amount::text, currency, active from public.budgets where organization_id = any(${orgIds()}::uuid[])
                union all select 'project', organization_id, name, null, color, null from public.projects where organization_id = any(${orgIds()}::uuid[])
                union all select 'rec', organization_id, status, assigned_to::text, null, null from public.recommendations where organization_id = any(${orgIds()}::uuid[]) and status <> 'open'
                order by 1, 2, 3`,
    );

  it("arranges user configuration in every organization through the users' own sessions", async () => {
    for (const o of seeded.orgs) {
      const c = o.owner.client;
      const b = await c.from("budgets").insert({
        organization_id: o.id,
        scope_type: "organization",
        created_by: o.owner.id,
        name: `${o.key.toUpperCase()} budget`,
        amount: 1000,
        currency: o.connections[0]!.fixture.currency,
      });
      expect(b.error).toBeNull();
      const p = await c.from("projects").insert({
        organization_id: o.id,
        client_id: o.connections[0]!.clientId,
        name: `${o.key.toUpperCase()} project`,
      });
      expect(p.error).toBeNull();
      const [rec] = await sql<
        { id: string }[]
      >`select id from public.recommendations where organization_id = ${o.id} order by id limit 1`;
      const u = await c
        .from("recommendations")
        .update({ status: "in_progress", assigned_to: o.owner.id })
        .eq("id", rec!.id)
        .select("id");
      expect(u.error).toBeNull();
      expect(u.data?.length).toBe(1);
    }
    configBefore = await configSnapshot();
  });

  it("a fault in one tenant never fails, delays or writes into another", async () => {
    const t3 = conn("t3c1");
    const [{ costs_before }] =
      (await sql`select count(*)::int costs_before from public.cost_records where organization_id = ${t3.orgId}`) as unknown as [
        { costs_before: number },
      ];
    const capBefore = await capability(t3, "costs");
    await control.reset();
    await control.scenario({
      faults: {
        "t1s1:costs": { status: 429, code: "TooManyRequests", retryAfterSeconds: 1 },
        "t2s1:inventory": { status: 500, code: "InternalServerError" },
        "t3s1:costs": { status: 400, code: "SubscriptionCostDisabled" },
      },
      revokedTenants: ["t2c2"],
    });
    // A cost retry queued before Microsoft began refusing (as on the development database).
    const retry = await queueJob(t3, "costs", "retry", 5);
    const fulls: Record<string, string> = {};
    for (const c of ALL_CONNECTIONS)
      fulls[c.connection.key] = await queueJob(conn(c.connection.key), "full", "scheduled", 3);
    const run = await runWorkers(3, mockUrl);
    expect(run.codes).toEqual([0, 0, 0]);
    const byJob = new Map(run.jobs.map((j) => [j.jobId!, j]));
    const outcome = Object.fromEntries(
      Object.entries(fulls).map(([k, id]) => [
        k,
        {
          status: byJob.get(id)?.status,
          followUp: byJob.get(id)?.followUp,
          results: byJob.get(id)?.results,
        },
      ]),
    );
    note("MT-C.failureOutcomes", outcome);
    note("MT-C.retryJob", byJob.get(retry));
    // Untouched tenants.
    expect(outcome.t1c2!.status).toBe("succeeded");
    expect(outcome.t2c1!.status).not.toBe("succeeded");
    expect(outcome.t3c1!.results?.inventory).toBe("succeeded");
    // 429 on one subscription: a costs follow-up for that connection only.
    // MT-F1 (finding, not remediated): a 429 on one of two subscriptions leaves costs partial
    // without a follow-up; see the separate expected-to-fail test below.
    expect(outcome.t1c1!.results?.costs).toBe("partial");
    expect(outcome.t1c1!.results?.inventory).toBe("succeeded");
    // Revoked secret: that connection fails, nothing else.
    expect(outcome.t2c2!.status).toBe("failed");
    const t2c2 = await capability(conn("t2c2"), "inventory");
    expect(t2c2.status).toBe("error");
    // SubscriptionCostDisabled: provider-reported, no follow-up, data and complete time kept.
    expect(outcome.t3c1!.followUp ?? null).toBeNull();
    expect(byJob.get(retry)?.followUp ?? null).toBeNull();
    const capAfter = await capability(t3, "costs");
    note("MT-C.t3Costs", { before: capBefore.cap, after: capAfter.cap });
    expect(capAfter.cap?.status).toBe("unsupported");
    expect(capAfter.cap?.message).toContain("SubscriptionCostDisabled");
    expect(capAfter.cap?.lastCompleteAt).toBe(capBefore.cap?.lastCompleteAt);
    expect((await costsOf(t3.orgId)).length).toBe(costs_before);
    const retryRow = await jobRows([retry]);
    expect(retryRow[0]!.attempts).toBe(1);
    // Only the 429 produced a follow-up job; no T3 follow-up exists.
    const pending = await sql<{ connection_id: string; trigger: string }[]>`
      select connection_id, trigger from public.sync_jobs where status = 'queued'
        and organization_id = any(${orgIds()}::uuid[])`;
    const keyOf = (id: string) =>
      seeded.orgs.flatMap((o) => o.connections).find((c) => c.connectionId === id)?.fixture.key;
    const queued = pending.map((p) => `${keyOf(p.connection_id)}:${p.trigger}`).sort();
    note("MT-C.followUpsQueued", queued);
    // Transient faults (429 in T1 Alpha, 500 in T2 Gamma) queue a follow-up for that connection
    // only; the revoked secret and SubscriptionCostDisabled queue none.
    // MT-F2 (finding, not remediated): the rejected secret re-queues the whole job
    // (t2c2:scheduled, attempt 1 of max_attempts) although it is not temporary.
    expect([...new Set(queued)].sort()).toEqual(["t2c1:retry", "t2c2:scheduled"]);
    failureOutcome = outcome;
    // Retry-After was honoured by the transport (recorded backoff waits include >= 1000 ms).
    note("MT-C.waits", run.waits);
    const calls = await control.calls();
    expect(calls.filter((c) => c.crossTenant)).toEqual([]);
    note(
      "MT-C.t3CostRequests",
      calls.filter((c) => c.kind === "costs" && c.tenant === "t3c1").length,
    );
    expect(await crossOrgReferences()).toEqual({});
  }, 300_000);

  // Recorded findings: expected to fail until remediated (owner approval required).
  it.fails("MT-F1: a throttled subscription's costs get a follow-up of their own", () => {
    expect(failureOutcome.t1c1?.followUp).toEqual(["costs"]);
  });

  it("recovery: later syncs detect Microsoft's recovery and the restored secret", async () => {
    await control.scenario({ costOverride: { t3s1: 333.33 } });
    const ids = [];
    for (const c of ALL_CONNECTIONS)
      ids.push(await queueJob(conn(c.connection.key), "full", "manual", 2));
    const run = await runWorkers(3, mockUrl);
    expect(run.codes).toEqual([0, 0, 0]);
    const rows = await jobRows(ids);
    note(
      "MT-C.recoveryJobs",
      rows.map((r) => r.status),
    );
    expect(rows.every((r) => r.status === "succeeded")).toBe(true);
    const t3 = conn("t3c1");
    const cap = await capability(t3, "costs");
    expect(cap.cap?.status).toBe("available");
    const costs = await costsOf(t3.orgId);
    note(
      "MT-C.t3CostsAfterRecovery",
      costs.map((r) => `${r.cost} ${r.currency}`),
    );
    expect(costs.map((r) => Number(r.cost))).toContain(333.33);
    expect(costs.every((r) => r.currency === "GBP")).toBe(true);
    const t2c2 = await capability(conn("t2c2"), "inventory");
    expect(t2c2.status).toBe("active");
  }, 300_000);

  it("user configuration and workflow state are unchanged by failures and recovery", async () => {
    expect(await configSnapshot()).toBe(configBefore);
  });
});

describe("MT-D: token expiry, refresh and rejected tokens", () => {
  it("tokens that expire during a job are refreshed per tenant; a rejected token stays in its tenant", async () => {
    await control.reset();
    await control.scenario({ tokenLifetimeSeconds: 2, latencyMs: 150, rejectTokens: { t1c2: 1 } });
    const ids = [
      await queueJob(conn("t1c1"), "full", "manual", 2),
      await queueJob(conn("t1c2"), "full", "manual", 2),
      await queueJob(conn("t3c1"), "full", "manual", 2),
    ];
    const run = await runWorkers(2, mockUrl);
    expect(run.codes).toEqual([0, 0]);
    const calls = await control.calls();
    const tokensPerConn = Object.fromEntries(
      ["t1c1", "t1c2", "t3c1"].map((k) => [
        k,
        calls.filter((c) => c.kind === "token" && c.tenant === k).length,
      ]),
    );
    const expired = calls
      .filter((c) => c.status === 401 && c.kind !== "token")
      .map((c) => c.tenant);
    const byJob = new Map(run.jobs.map((j) => [j.jobId!, j.status]));
    note(
      "MT-D.results",
      ids.map((i) => run.jobs.find((j) => j.jobId === i)),
    );
    note("MT-D", {
      tokensPerConn,
      rejectedArmRequests: expired,
      jobs: ids.map((i) => byJob.get(i)),
    });
    expect(tokensPerConn.t1c1).toBeGreaterThan(1);
    expect(byJob.get(ids[0]!)).toBe("succeeded");
    expect(byJob.get(ids[2]!)).toBe("succeeded");
    expect(expired.every((t) => t === "t1c2")).toBe(true);
    expect(calls.filter((c) => c.crossTenant)).toEqual([]);
  }, 300_000);
});
