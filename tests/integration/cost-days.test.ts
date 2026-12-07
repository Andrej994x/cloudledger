import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CostQueryRow } from "@/lib/cloud/providers/azure/client";
import { addDays, diffDays, endOfMonth, startOfMonth } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb } from "./helpers";
import {
  currentSubscription,
  ScriptedReader,
  setSubscription,
  TENANT,
  TODAY,
  vm,
} from "./scripted-reader";

/**
 * B3-W3 regression tests through the real worker (F-13, F-24): a budget's spend and forecast
 * treat a covered, settled day without cost records as a confirmed zero, and a recent day
 * without records (Azure reports usage up to 72 hours late) as unknown — never as zero.
 *
 * The run is pinned to the 20th of the previous month so the budget period has a fixed shape.
 */

const RUN_DAY = addDays(startOfMonth(addDays(startOfMonth(TODAY), -1)), 19);
const MONTH_START = startOfMonth(RUN_DAY);
const REMAINING = diffDays(endOfMonth(RUN_DAY), RUN_DAY);

describe("B3-W3: zero versus missing cost days through the worker", () => {
  const db = admin();
  const sql = rawDb();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("cost-days"), "Cost Days Org");
  });
  afterAll(async () => {
    await sql.end();
  });

  /** Syncs one client whose VM is billed `daily[i]` EUR on day i of the month (missing = no rows). */
  async function budgetAfterSync(daily: Record<number, number>) {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: "Cost days",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    setSubscription(randomUUID());
    const machine = vm("vm-days");
    const reader = new ScriptedReader();
    reader.graph = [machine];
    reader.costs = Object.entries(daily).map(([day, cost]): CostQueryRow => ({
      usageDate: addDays(MONTH_START, Number(day) - 1),
      resourceId: machine.id,
      serviceName: "Virtual Machines",
      chargeType: "usage",
      cost,
      currency: "EUR",
    }));
    expect(machine.subscriptionId).toBe(currentSubscription());
    const budget = await db
      .from("budgets")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        scope_type: "client",
        name: "Monthly",
        period: "monthly",
        amount: 100_000,
        currency: "EUR",
        thresholds: [1],
      })
      .select("id")
      .single();
    if (budget.error) throw budget.error;
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        connection_id: conn.data.id,
        kind: "full",
        trigger: "manual",
        status: "running",
        attempts: 1,
      })
      .select("*")
      .single();
    if (job.error) throw job.error;
    const outcome = await runSyncJob(job.data, {
      db,
      provider: new AzureProvider(reader),
      now: () => new Date(`${RUN_DAY}T12:00:00Z`),
    });
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
    expect(outcome.capabilityResults.costs?.status).toBe("succeeded");
    const alerts = await db
      .from("budget_alerts")
      .select("period_start, actual_amount, forecast_amount")
      .eq("budget_id", budget.data.id);
    expect(alerts.data).toHaveLength(1);
    const a = alerts.data![0]!;
    expect(a.period_start).toBe(MONTH_START);
    return { actual: Number(a.actual_amount), forecast: Number(a.forecast_amount) };
  }

  it("counts settled days without charges as zero spend, not as missing data (F-13)", async () => {
    // Billed 1st–10th, nothing since. The read covers the whole month and the 11th–17th are
    // settled (older than 72 hours): the recent run rate is zero. It used to be taken from the
    // 4th–10th, as if billing had stopped arriving after the 10th.
    const daily = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, 100]));
    const { actual, forecast } = await budgetAfterSync(daily);
    expect(actual).toBe(1000);
    expect(forecast).toBe(1000);
  });

  it("projects unreported recent days instead of counting them as zero (F-24)", async () => {
    // Billed 1st–10th; the 11th–17th are settled zeros; the 18th and 19th are not reported
    // yet (within 72 hours) and the 20th already has 70. The run rate is over the five known
    // days of the last seven (0, 0, 0, 0, 70 → 14/day), and the two unknown days are
    // projected at it. They used to count as zero days, diluting the rate to 10/day.
    const daily = { ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, 100])) };
    daily[20] = 70;
    const { actual, forecast } = await budgetAfterSync(daily);
    expect(actual).toBe(1070);
    expect(forecast).toBeCloseTo(1070 + 14 * (REMAINING + 2), 2);
  });
});
