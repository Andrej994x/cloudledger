import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";

/**
 * F-530: cost summaries over a year of 166,667 cost rows timed out (57014) because the
 * client-visibility check ran once per cost row. A signed-in owner now gets every summary the
 * executive and monthly cost reports request within the 8-second statement timeout of the
 * `authenticated` role, repeatedly (so the cached generic plan is exercised too), with totals
 * equal to the database's own sums. Row Level Security is unchanged: another user sees nothing.
 */

const ROWS = 166_667;
const FROM = "2026-01-01";
const TO = "2026-12-31";
/** Far below the 8 s statement timeout, with room for slow CI runners. */
const BUDGET_MS = 5_000;

describe("F-530: cost summaries at the scale of a year", () => {
  const db = admin();
  let owner: TestUser;
  let orgId: string;

  beforeAll(async () => {
    owner = await createTestUser("cost-scale");
    orgId = await createOrg(owner, "Cost Scale Org");
    const sql = rawDb();
    try {
      const [client] = await sql`
        insert into public.clients (organization_id, name) values (${orgId}, 'Scale client')
        returning id`;
      const [conn] = await sql`
        insert into public.cloud_connections (organization_id, client_id, provider, display_name,
          auth_method, application_id, status)
        values (${orgId}, ${client!.id}, 'azure', 'Scale', 'service_principal', ${randomUUID()}, 'active')
        returning id`;
      const [sub] = await sql`
        insert into public.cloud_subscriptions (organization_id, client_id, connection_id,
          provider, external_id, display_name)
        values (${orgId}, ${client!.id}, ${conn!.id}, 'azure', ${randomUUID()}, 'Scale sub')
        returning id`;
      // One resource per ten cost rows, so the resource join is exercised as in real data.
      await sql`
        insert into public.resources (organization_id, client_id, connection_id, subscription_id,
          provider, external_id, name, provider_type, category)
        select ${orgId}, ${client!.id}, ${conn!.id}, ${sub!.id}, 'azure',
               '/scale/' || g, 'vm-' || g, 'microsoft.compute/virtualmachines', 'compute'
          from generate_series(1, ${Math.floor(ROWS / 10) + 1}) g`;
      await sql`
        insert into public.cost_records (organization_id, client_id, subscription_id, resource_id,
          usage_date, service_name, resource_group, region, cost, currency, dedupe_key, source)
        select ${orgId}, ${client!.id}, ${sub!.id}, r.id, ${FROM}::date + (g % 365),
               'Service-' || (g % 100), 'rg-' || (g % 20), 'westeurope', 1.25,
               case when g % 2 = 0 then 'USD' else 'EUR' end, 'scale-' || g, 'synthetic'
          from generate_series(1, ${ROWS}) g
          join public.resources r
            on r.organization_id = ${orgId} and r.external_id = '/scale/' || (g / 10 + 1)`;
      // Settle the tables before timing them, as a table that has been in use for a year is.
      // A bulk insert this large also triggers Postgres's insert-driven autovacuum; left to
      // itself it ran while the summaries were being timed and slowed one of them past the
      // budget in full runs. VACUUM here does that work up front and refreshes statistics.
      await sql`vacuum (analyze) public.cost_records`;
      await sql`vacuum (analyze) public.resources`;
    } finally {
      await sql.end();
    }
  }, 300_000);

  afterAll(async () => {
    if (orgId) await db.from("organizations").delete().eq("id", orgId);
  }, 120_000);

  it("returns every report summary within the timeout, repeatedly, with exact totals", async () => {
    const groups = [
      "month",
      "month",
      "month",
      "month",
      "month",
      "month",
      "day",
      "client",
      "subscription",
      "service",
      "resource_group",
      "category",
      "resource",
      "total",
    ];
    for (const group of groups) {
      const started = Date.now();
      const { data, error } = await owner.client.rpc("cost_summary", {
        p_org: orgId,
        p_from: FROM,
        p_to: TO,
        p_group: group,
      });
      const elapsed = Date.now() - started;
      expect(error, `${group}: ${error?.code} ${error?.message}`).toBeNull();
      expect(elapsed, `${group} took ${elapsed} ms`).toBeLessThan(BUDGET_MS);
      expect(data!.length, group).toBeGreaterThan(0);
    }

    const { data: total } = await owner.client.rpc("cost_summary", {
      p_org: orgId,
      p_from: FROM,
      p_to: TO,
      p_group: "total",
    });
    // 83,333 USD rows and 83,334 EUR rows at 1.25 each; currencies are never summed.
    expect(total!.map((r) => [r.currency, Number(r.amount)])).toEqual([
      ["EUR", 83_334 * 1.25],
      ["USD", 83_333 * 1.25],
    ]);
  }, 300_000);

  it("still shows another user nothing", async () => {
    const outsider = await createTestUser("cost-scale-outsider");
    const { data, error } = await outsider.client.rpc("cost_summary", {
      p_org: orgId,
      p_from: FROM,
      p_to: TO,
      p_group: "total",
    });
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});
