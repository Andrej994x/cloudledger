import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { LiveRepository } from "@/lib/data/live-repository";
import { addDays } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb, seedEstate, type TestUser } from "./helpers";
import {
  currentSubscription,
  ScriptedReader,
  setSubscription,
  TENANT,
  TODAY,
  vm,
} from "./scripted-reader";

/**
 * B3-W1 regression tests (F-502, F-531, F-402): the Data API returns at most 1,000 rows per
 * request (`supabase/config.toml` max_rows), so every read that must be complete pages over a
 * total order. Each case stores more than 1,000 rows and checks that all of them arrive —
 * through the signed-in repository (Row Level Security applies) and in the worker.
 */
describe("B3-W1: complete reads beyond the 1,000-row Data API cap", () => {
  const sql = rawDb();
  let owner: TestUser;
  let orgId: string;
  let repo: LiveRepository;
  let estate: Awaited<ReturnType<typeof seedEstate>>;

  beforeAll(async () => {
    owner = await createTestUser("complete-reads");
    orgId = await createOrg(owner, "Complete Reads Org");
    estate = await seedEstate(orgId, "Big Client");
    repo = new LiveRepository(owner.client, orgId, owner.id);
  }, 120_000);
  afterAll(async () => {
    await sql.end();
  });

  async function addResources(n: number, prefix: string) {
    await sql`
      insert into public.resources (organization_id, client_id, connection_id, subscription_id,
        provider, external_id, name, provider_type, category, region, resource_group)
      select ${orgId}, ${estate.clientId}, ${estate.connectionId}, ${estate.subscriptionId},
        'azure', '/subscriptions/x/resourceGroups/rg/providers/Microsoft.Compute/disks/' || ${prefix} || g,
        ${prefix} || lpad(g::text, 5, '0'), 'microsoft.compute/disks', 'storage', 'westeurope', 'rg'
        from generate_series(1, ${n}) g`;
  }

  it("sums every cost record of a resource per day and currency (F-502)", async () => {
    // 1,200 one-unit records on one day: 600 USD and 600 EUR. The old read stopped at 1,000
    // records and reported 500 + 500.
    const day = addDays(TODAY, -3);
    await sql`
      insert into public.cost_records (organization_id, client_id, subscription_id, resource_id,
        usage_date, service_name, cost, currency, dedupe_key)
      select ${orgId}, ${estate.clientId}, ${estate.subscriptionId}, ${estate.resourceId},
        ${day}::date, 'Svc ' || g, 1, case when g % 2 = 0 then 'USD' else 'EUR' end, 'rdc-' || g
        from generate_series(1, 1200) g`;
    const rows = await repo.resourceDailyCosts(estate.resourceId, day, day);
    expect(rows.map((r) => [r.key, r.currency, r.amount])).toEqual([
      [day, "EUR", 600],
      [day, "USD", 600],
    ]);
  });

  it("returns every cost group, each (key, currency) exactly once (F-502)", async () => {
    // The previous test stored 1,200 services: 600 in each currency.
    const day = addDays(TODAY, -3);
    const rows = await repo.costSummary({
      from: day,
      to: day,
      groupBy: "service",
      clientId: estate.clientId,
    });
    expect(rows).toHaveLength(1200);
    expect(new Set(rows.map((r) => `${r.key}|${r.currency}`)).size).toBe(1200);
    const usd = rows.filter((r) => r.currency === "USD").reduce((a, r) => a + r.amount, 0);
    expect(usd).toBe(600);
  });

  it("lists every recommendation and finding (F-531)", async () => {
    await sql`
      insert into public.recommendations (organization_id, client_id, rule_id, category, priority,
        title, explanation, recommended_action, dedupe_key, sources, provider_identity,
        advisor_savings_amount, savings_currency)
      select ${orgId}, ${estate.clientId}, 'advisor.cost', 'cost', 'low', 'Rec ' || g, 'x', 'y',
        'bulk:' || g, '{advisor}', 'bulk:' || g, 1, 'EUR'
        from generate_series(1, 1500) g`;
    await sql`
      insert into public.security_findings (organization_id, client_id, rule_id, source,
        dedupe_key, title, severity, description)
      select ${orgId}, ${estate.clientId}, 'bulk.rule', 'defender', 'bulk:' || g,
        'Finding ' || g, 'low', 'x'
        from generate_series(1, 1200) g`;
    const recs = await repo.listRecommendations({ clientId: estate.clientId, statuses: ["open"] });
    expect(recs).toHaveLength(1501); // 1,500 + the seeded estate's recommendation
    expect(new Set(recs.map((r) => r.id)).size).toBe(1501);
    expect(recs.filter((r) => r.advisorSavingsAmount === "1")).toHaveLength(1500);
    const findings = await repo.listFindings({ clientId: estate.clientId });
    expect(findings).toHaveLength(1201);
  });

  it("reads the whole topology and the latest metric of every resource (F-502)", async () => {
    await addResources(1100, "disk-");
    await sql`
      insert into public.metric_records (organization_id, client_id, resource_id, metric,
        aggregation, granularity, bucket_start, value)
      select r.organization_id, r.client_id, r.id, 'disk_iops', 'average', 'P1D',
        date_trunc('day', now()) - (d || ' days')::interval, 1
        from public.resources r cross join generate_series(1, 2) d
       where r.client_id = ${estate.clientId} and r.name like 'disk-%'`;
    const topology = await repo.getTopology({ clientId: estate.clientId });
    expect(topology.resources).toHaveLength(1101);
    const latest = await repo.latestMetricTimes(estate.clientId);
    expect(latest.size).toBe(1100);
    // Each resource's latest bucket is the most recent of its two days.
    const newest = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    expect([...latest.values()].every((t) => t.slice(0, 10) === newest)).toBe(true);
  });

  it("exports the complete estate and marks a bounded read as partial (F-402)", async () => {
    const all = await fetchAllResources(repo, { clientId: estate.clientId });
    expect(all).toMatchObject({ total: 1101, truncated: false });
    expect(new Set(all.rows.map((r) => r.id)).size).toBe(1101);

    const bounded = await fetchAllResources(repo, { clientId: estate.clientId }, 700);
    expect(bounded).toMatchObject({ total: 1101, truncated: true });
    expect(bounded.rows).toHaveLength(700);
    expect(truncationNotice(bounded)).toMatch(/^Only the first 700 of 1,101 resources/);
  });

  it("evaluates budgets over more than 1,000 day and currency groups in the worker (F-502)", async () => {
    const db = admin();
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Budget ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: "Budgets",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    setSubscription(randomUUID());
    const sub = currentSubscription();
    const reader = new ScriptedReader();
    reader.graph = [vm("a")];
    const resourceId = `/subscriptions/${sub}/resourceGroups/rg-app/providers/Microsoft.Compute/virtualMachines/a`;
    // The last 90 days come from Azure in three currencies (270 groups) ...
    reader.costs = Array.from({ length: 90 }, (_, i) =>
      ["CHF", "EUR", "USD"].map((currency) => ({
        usageDate: addDays(TODAY, -i),
        resourceId,
        serviceName: "Virtual Machines",
        chargeType: "usage",
        cost: 5,
        currency,
      })),
    ).flat();
    const job = async () => {
      const j = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: conn.data.id,
          kind: "costs",
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("*")
        .single();
      if (j.error) throw j.error;
      const outcome = await runSyncJob(j.data, { db, provider: new AzureProvider(reader) });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", j.data.id);
      return outcome;
    };
    expect((await job()).capabilityResults.costs?.status).toBe("succeeded");
    // ... and 310 older days are already stored (930 groups): 1,200 groups in the budget's
    // 400-day read, ordered by day. Only the first 1,000 used to arrive: the current month
    // was missing, so the budget looked unspent.
    const subId = (
      await db.from("cloud_subscriptions").select("id").eq("connection_id", conn.data.id).single()
    ).data!.id;
    await sql`
      insert into public.cost_records (organization_id, client_id, subscription_id, usage_date,
        service_name, cost, currency, dedupe_key)
      select ${orgId}, ${clientId}, ${subId}, ${TODAY}::date - d, 'Old', 5, c, 'old-' || d || c
        from generate_series(90, 399) d cross join unnest(array['CHF', 'EUR', 'USD']) c`;
    const budget = await db
      .from("budgets")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        scope_type: "client",
        name: "USD cap",
        amount: 1,
        currency: "USD",
        thresholds: [100],
      })
      .select("id")
      .single();
    if (budget.error) throw budget.error;
    await job();
    const alerts = await db
      .from("budget_alerts")
      .select("threshold, currency, actual_amount")
      .eq("budget_id", budget.data.id);
    expect(alerts.data).toEqual([expect.objectContaining({ threshold: 100, currency: "USD" })]);
    expect(Number(alerts.data![0]!.actual_amount)).toBeGreaterThanOrEqual(5);
  });
});
