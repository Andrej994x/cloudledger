import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { LiveRepository } from "@/lib/data/live-repository";
import { addDays } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  type TestUser,
} from "./helpers";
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

  it("names every resource that is connected to one of them (L-04)", async () => {
    await sql`
      insert into public.resource_relationships (organization_id, client_id, source_resource_id,
        target_resource_id, relation_type, origin)
      select organization_id, client_id, id, ${estate.resourceId}, 'member_of', 'verified'
        from public.resources where client_id = ${estate.clientId} and name like 'disk-%'`;
    const { relationships, related } = await repo.listRelationshipsFor(estate.resourceId);
    expect(relationships).toHaveLength(1100);
    expect(new Set(related.map((r) => r.id)).size).toBe(1100);
    await sql`delete from public.resource_relationships where target_resource_id = ${estate.resourceId}`;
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

  it("lists every client, archived ones included (more than 1,000)", async () => {
    await sql`insert into public.clients (organization_id, name)
      select ${orgId}, 'Many ' || lpad(g::text, 5, '0') from generate_series(1, 1050) g`;
    const clients = await repo.listClients({ includeArchived: true });
    expect(clients.filter((c) => c.name.startsWith("Many "))).toHaveLength(1050);
    expect(new Set(clients.map((c) => c.id)).size).toBe(clients.length);
  });

  it("lists every subscription, project, budget and client of a member", async () => {
    await sql`insert into public.cloud_subscriptions (organization_id, client_id, connection_id,
        provider, external_id, display_name)
      select ${orgId}, ${estate.clientId}, ${estate.connectionId}, 'azure',
        gen_random_uuid()::text, 'Many ' || g from generate_series(1, 1020) g`;
    await sql`insert into public.projects (organization_id, client_id, name)
      select ${orgId}, ${estate.clientId}, 'Many ' || g from generate_series(1, 1020) g`;
    await sql`insert into public.budgets (organization_id, client_id, scope_type, name, amount,
        currency, period)
      select ${orgId}, ${estate.clientId}, 'client', 'Many ' || g, 10, 'EUR', 'monthly'
        from generate_series(1, 1020) g`;
    const many = (rows: readonly object[], key: string) =>
      rows.filter((r) => String((r as Record<string, unknown>)[key]).startsWith("Many ")).length;
    expect(many(await repo.listSubscriptions(estate.clientId), "displayName")).toBe(1020);
    expect(many(await repo.listProjects(), "name")).toBe(1020);
    expect(many(await repo.listBudgets(), "name")).toBe(1020);

    const member = await createTestUser("many-clients");
    await addMember(orgId, member, "viewer", "restricted");
    await sql`insert into public.client_members (organization_id, user_id, client_id)
      select ${orgId}, ${member.id}, id from public.clients
        where organization_id = ${orgId} and name like 'Many %'`;
    const listed = (await repo.listMembers()).find((x) => x.userId === member.id)!;
    expect(listed.clientIds).toHaveLength(1050);

    // Saving the member again keeps all of them, and takes away many at once.
    const now = async () =>
      (await repo.listMembers()).find((x) => x.userId === member.id)!.clientIds.length;
    await repo.updateMember(member.id, { role: "finance", clientIds: listed.clientIds });
    expect(await now()).toBe(1050);
    await repo.updateMember(member.id, { clientIds: listed.clientIds.slice(0, 40) });
    expect(await now()).toBe(40);
  });

  it("lists every environment, rule, policy, saved view, invitation, member and filter (L-04)", async () => {
    const n = 1050;
    await sql`insert into public.environments (organization_id, name, kind)
      select ${orgId}, 'Many ' || g, 'custom' from generate_series(1, ${n}) g`;
    await sql`insert into public.classification_rules (organization_id, client_id, name, match_type,
        match_value, project_id)
      select ${orgId}, ${estate.clientId}, 'Many ' || g, 'name_pattern', 'never-' || g,
        ${estate.projectId} from generate_series(1, ${n}) g`;
    await sql`insert into public.governance_policies (organization_id, client_id, required_tags)
      select ${orgId}, id, array['many'] from public.clients
        where organization_id = ${orgId} and name like 'Many %'`;
    await sql`insert into public.saved_views (organization_id, user_id, page, name, state)
      select ${orgId}, ${owner.id}, 'changes', 'Many ' || g, '{}' from generate_series(1, ${n}) g`;
    // Invitations of a long time: an organization may write only a few each hour.
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`insert into public.organization_invitations (organization_id, email, role,
          token_hash, revoked_at)
        select ${orgId}, 'many' || g || '@invite.example', 'viewer',
          encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), now()
          from generate_series(1, ${n}) g`;
    });
    await sql`insert into public.resources (organization_id, client_id, connection_id,
        subscription_id, provider, external_id, name, provider_type, category, region, resource_group)
      select ${orgId}, ${estate.clientId}, ${estate.connectionId}, ${estate.subscriptionId}, 'azure',
        '/subscriptions/x/resourceGroups/many-' || g || '/providers/Microsoft.Compute/disks/f',
        'f' || g, 'microsoft.compute/disks', 'storage', 'westeurope', 'many-' || g
        from generate_series(1, ${n}) g`;
    const many = (rows: readonly { name: string }[]) =>
      new Set(rows.filter((r) => r.name.startsWith("Many ")).map((r) => r.name)).size;
    expect(many(await repo.listEnvironments())).toBe(n);
    const rules = await repo.listClassificationRules();
    expect(many(rules)).toBe(n);
    expect(rules.map((r) => r.priority)).toEqual(
      rules.map((r) => r.priority).sort((a, b) => a - b),
    );
    const policies = (await repo.listPolicies()).filter((p) => p.requiredTags[0] === "many");
    expect(policies).toHaveLength(1050);
    expect(many(await repo.listSavedViews("changes"))).toBe(n);
    expect(new Set((await repo.listInvitations()).map((i) => i.email)).size).toBeGreaterThanOrEqual(
      n,
    );
    const groups = (await repo.resourceFacets(estate.clientId)).filter(
      (f) => f.facet === "resource_group" && f.value.startsWith("many-"),
    );
    expect(groups).toHaveLength(n);
  });

  it("reads the whole history of a finding, a recommendation and an alert (L-04)", async () => {
    const n = 1010;
    const [finding] = await sql<{ id: string }[]>`
      select id from public.security_findings where organization_id = ${orgId} limit 1`;
    const [recommendation] = await sql<{ id: string }[]>`
      select id from public.recommendations where organization_id = ${orgId} limit 1`;
    const add = (table: string, column: string, id: string) =>
      sql`insert into ${sql("public." + table)} (organization_id, client_id, ${sql(column)},
          event_type, note, created_at)
        select ${orgId}, ${estate.clientId}, ${id}, 'note', 'N ' || g,
          now() - (g || ' minutes')::interval from generate_series(1, ${n}) g`;
    await add("security_finding_history", "finding_id", finding!.id);
    await add("recommendation_history", "recommendation_id", recommendation!.id);
    const notes = (rows: readonly { note: string | null }[]) =>
      new Set(rows.map((r) => r.note).filter((x) => x?.startsWith("N "))).size;
    expect(notes(await repo.getFindingHistory(finding!.id))).toBe(n);
    expect(notes(await repo.getRecommendationHistory(recommendation!.id))).toBe(n);
  });

  it("records a report of a restricted member for every one of 1,050 clients (C-18)", async () => {
    const member = await createTestUser("many-reports");
    await addMember(orgId, member, "cloud_engineer", "restricted");
    await sql`insert into public.client_members (organization_id, user_id, client_id)
      select ${orgId}, ${member.id}, id from public.clients
        where organization_id = ${orgId} and name like 'Many %'`;
    const mine = new LiveRepository(member.client, orgId, member.id);
    await mine.recordReport({
      clientId: null,
      reportType: "executive",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
      format: "csv",
    });
    const [written] = await sql<{ rows: number; clients: number; whole: number }[]>`
      select count(*)::int as rows, count(distinct client_id)::int as clients,
        count(*) filter (where client_id is null)::int as whole
        from public.reports where generated_by = ${member.id}`;
    expect(written).toEqual({ rows: 1050, clients: 1050, whole: 0 });
  });

  it("names every principal when one id stands in several directories of a client", async () => {
    // 700 ids are one request, and 1,400 rows are its answer.
    const connections = await sql<{ id: string }[]>`
      insert into public.cloud_connections (organization_id, client_id, provider, display_name,
        auth_method, external_tenant_id, application_id, status)
      select ${orgId}, ${estate.clientId}, 'microsoft_graph', 'Names ' || g, 'service_principal',
        gen_random_uuid()::text, gen_random_uuid()::text, 'active' from generate_series(1, 2) g
      returning id`;
    await sql`
      insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id,
        object_type, object_id, display_name, first_seen_at, last_seen_at)
      select ${orgId}, ${estate.clientId}, c.id, c.external_tenant_id, 'user',
        '0d0d0d0d-0000-4000-8000-' || lpad(g::text, 12, '0'), c.display_name || ' ' || g, now(), now()
        from public.cloud_connections c, generate_series(1, 700) g
       where c.id in ${sql(connections.map((c) => c.id))}`;
    const wanted = Array.from(
      { length: 700 },
      (_, i) => `0D0D0D0D-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    );
    const names = await repo.directoryNames(estate.clientId, wanted);
    expect(new Set(names.map((n) => `${n.connectionId} ${n.objectId}`)).size).toBe(1400);
    expect(names).toHaveLength(1400);
  });

  it("a list with exactly as many rows as one request returns is complete, not an error", async () => {
    const other = await seedEstate(orgId, "Exactly 1,000");
    await sql`delete from public.health_events where client_id = ${other.clientId}`;
    await sql`insert into public.health_events (organization_id, client_id, source, external_id,
        health_state, title, started_at)
      select ${orgId}, ${other.clientId}, 'service_health', 'exact-' || g, 'degraded', 'E ' || g,
        now() from generate_series(1, 1000) g`;
    expect(await repo.listHealthEvents({ clientId: other.clientId })).toHaveLength(1000);
  });

  it("sorts the complete sync history and report history, not one page", async () => {
    const [one] = await sql<{ id: string }[]>`
      insert into public.cloud_connections (organization_id, client_id, provider, auth_method,
        external_tenant_id, application_id, display_name, status)
      select organization_id, client_id, provider, auth_method, gen_random_uuid()::text,
        gen_random_uuid()::text, '0 first', status
        from public.cloud_connections where id = ${estate.connectionId}
      returning id`;
    await sql`insert into public.sync_jobs (organization_id, client_id, connection_id, kind,
        trigger, status, created_at, finished_at)
      select ${orgId}, ${estate.clientId}, ${estate.connectionId}, 'full', 'manual', 'succeeded',
        now() - (g || ' minutes')::interval, now() from generate_series(1, 59) g`;
    await sql`insert into public.sync_jobs (organization_id, client_id, connection_id, kind,
        trigger, status, created_at, finished_at)
      values (${orgId}, ${estate.clientId}, ${one!.id}, 'full', 'manual', 'failed',
        now() - interval '5 days', now())`;
    const at = { clientId: estate.clientId, page: 1, pageSize: 10 };
    const by = async (field: "createdAt" | "connection" | "status", direction: "asc" | "desc") =>
      (await repo.listSyncJobs({ ...at, sort: { field, direction } })).rows[0]!;
    expect((await by("createdAt", "asc")).connectionId).toBe(one!.id);
    expect((await by("connection", "asc")).connectionId).toBe(one!.id);
    expect((await by("connection", "desc")).connectionId).toBe(estate.connectionId);
    expect((await by("status", "asc")).status).toBe("failed");
    const newest = await repo.listSyncJobs(at);
    expect(newest.rows.map((j) => j.createdAt)).toEqual(
      newest.rows
        .map((j) => j.createdAt)
        .sort()
        .reverse(),
    );

    await sql`insert into public.reports (organization_id, client_id, report_type, date_from,
        date_to, format, generated_by, generated_at)
      select ${orgId}, ${estate.clientId}, 'monthly_cost', '2026-11-01', '2026-11-30', 'html',
        ${owner.id}, now() - (g || ' minutes')::interval from generate_series(1, 30) g`;
    await sql`insert into public.reports (organization_id, client_id, report_type, date_from,
        date_to, format, generated_by, generated_at)
      values (${orgId}, null, 'executive', '2026-01-01', '2026-01-31', 'csv', ${owner.id},
        now() - interval '9 days')`;
    const first = async (field: "reportType" | "period" | "format" | "client") =>
      (await repo.listReports({ page: 1, pageSize: 10, sort: { field, direction: "asc" } }))
        .rows[0]!;
    expect((await first("reportType")).reportType).toBe("executive");
    expect((await first("period")).dateFrom).toBe("2026-01-01");
    expect((await first("format")).format).toBe("csv");
    expect((await first("client")).clientId).toBe(estate.clientId);
  });

  it("a tenant with 250 subscriptions: stored resources are found and every date is set", async () => {
    const db = admin();
    const one = await seedEstate(orgId, `Wide ${randomUUID().slice(0, 6)}`);
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.scopeFilter = true;
    reader.extraSubscriptions = Array.from({ length: 249 }, () => randomUUID());
    const ids = [currentSubscription(), ...reader.extraSubscriptions];
    await sql`update public.cloud_connections
                 set external_tenant_id = ${TENANT}, new_subscriptions = 'include', is_synthetic = false
               where id = ${one.connectionId}`;
    // One stored resource in each: an address with 250 ids is refused by the Data API.
    reader.graph = ids.map((id, n) => ({
      ...vm(`wide-${n}`),
      id: `/subscriptions/${id}/resourceGroups/rg-app/providers/Microsoft.Compute/virtualMachines/wide-${n}`,
      subscriptionId: id,
    }));
    const run = async (kind: string) => {
      const j = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: one.clientId,
          connection_id: one.connectionId,
          kind,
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
    await run("inventory");
    await sql`update public.cloud_subscriptions set last_sync_at = null where connection_id = ${one.connectionId}`;
    // The stored machine of every subscription is found and asked about: 200 in one run, those
    // not reached first in the next one.
    await run("metrics");
    expect(reader.metricCalls.size).toBe(200);
    await run("metrics");
    const asked = [...reader.metricCalls].join(" ").toLowerCase();
    expect(ids.filter((id) => !asked.includes(id))).toEqual([]);
    const [state] = await sql<{ dated: number }[]>`
      select count(*)::int as dated from public.cloud_subscriptions
       where connection_id = ${one.connectionId} and last_sync_at is not null`;
    expect(state!.dated).toBe(250);
  }, 120_000);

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
    // One that stands behind 1,000 others is evaluated too, and so is a rule (L-04).
    const last = "ffffffff-ffff-4fff-bfff-" + randomUUID().slice(-12);
    await sql`insert into public.budgets (organization_id, client_id, scope_type, name, amount,
        currency, thresholds)
      select ${orgId}, ${clientId}, 'client', 'Far ' || g, 1000000, 'JPY', array[100]
        from generate_series(1, 1000) g`;
    await sql`insert into public.budgets (id, organization_id, client_id, scope_type, name, amount,
        currency, thresholds)
      values (${last}, ${orgId}, ${clientId}, 'client', 'Last cap', 1, 'EUR', array[100])`;
    await job();
    const far = await db.from("budget_alerts").select("currency").eq("budget_id", last);
    expect(far.data).toEqual([{ currency: "EUR" }]);
    const alerts = await db
      .from("budget_alerts")
      .select("threshold, currency, actual_amount")
      .eq("budget_id", budget.data.id);
    expect(alerts.data).toEqual([expect.objectContaining({ threshold: 100, currency: "USD" })]);
    expect(Number(alerts.data![0]!.actual_amount)).toBeGreaterThanOrEqual(5);
  });
});
