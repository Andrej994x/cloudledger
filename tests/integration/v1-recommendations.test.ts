import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { advisorIdentityKey } from "@/lib/domain/advisor-identity";
import { compareDecimal } from "@/lib/domain/decimal";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";
import {
  advice,
  currentSubscription,
  ScriptedReader,
  setSubscription,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * V1 product contract, recommendations (CBD-28, OD-C03-04, OD-C03-15 as amended, OD-C03-18):
 * one record per Azure Advisor recommendation id; Advisor's state beside the workflow; savings
 * estimates stored and read back exactly, individually; nothing defaulted; old-style
 * CloudLedger records cannot be written as current.
 */

const withExt = (row: ReturnType<typeof advice>, ext: Record<string, unknown>, extra = {}) => ({
  ...row,
  properties: { ...row.properties, extendedProperties: ext, ...extra },
});

describe("V1 recommendations: Advisor records, exact savings, provider state", () => {
  const db = admin();
  let orgId: string;
  let owner: TestUser;

  beforeAll(async () => {
    owner = await createTestUser("v1-recs-owner");
    orgId = await createOrg(owner, "V1 Recommendations Org");
  });

  async function connection() {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data!.id,
        provider: "azure",
        display_name: "V1",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const clientId = client.data!.id;
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("a")];
    const sync = async () => {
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
      const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const recs = async () =>
      (
        await db
          .from("recommendations")
          .select(
            "*, savings_text:advisor_savings_amount::text, annual_text:advisor_annual_savings_amount::text",
          )
          .eq("client_id", clientId)
          .order("external_id")
      ).data!;
    const history = async (id: string) =>
      (
        await db
          .from("recommendation_history")
          .select("event_type, note")
          .eq("recommendation_id", id)
          .order("created_at")
      ).data!;
    return { clientId, reader, sync, recs, history };
  }

  describe("individual savings estimates (CBD-28a, N7, N8)", () => {
    it("stores and reads back each value exactly, with its currency, never summed", async () => {
      const c = await connection();
      const big = "12345678901234567890.123456789";
      c.reader.advisor = [
        withExt(advice(vm("a"), "s1"), { savingsAmount: big, savingsCurrency: "EUR" }),
        withExt(advice(vm("a"), "s2"), { annualSavingsAmount: "1.5e-7", savingsCurrency: "EUR" }),
        withExt(advice(vm("a"), "s3"), {
          savingsAmount: "2E+3",
          annualSavingsAmount: "24000.000",
          savingsCurrency: "USD",
        }),
      ];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.advisor?.status).toBe("succeeded");
      const [s1, s2, s3] = await c.recs();
      expect(compareDecimal(s1!.savings_text!, big)).toBe(0);
      expect(s1).toMatchObject({ annual_text: null, savings_currency: "EUR" });
      expect(s2).toMatchObject({ savings_text: null, savings_currency: "EUR" });
      expect(compareDecimal(s2!.annual_text!, "0.00000015")).toBe(0);
      expect(compareDecimal(s3!.savings_text!, "2000")).toBe(0);
      expect(compareDecimal(s3!.annual_text!, "24000")).toBe(0);
      expect(s1!.limitations).toMatch(/must not be added together/);
      expect(s1!.estimated_monthly_savings).toBeNull();
      expect(s1!.evidence).toMatchObject({
        advisorSavings: [{ field: "savingsAmount", source: big, currency: "EUR" }],
      });

      // Selected as text (as the repository does), never through a JavaScript number.
      const exact = await db
        .from("recommendations")
        .select("id, savings:advisor_savings_amount::text")
        .eq("id", s1!.id)
        .single();
      expect(exact.data!.savings).toBe(big);
    });

    it("keeps a stored value exact when a later read marks the record not returned (CX-V1-01)", async () => {
      const c = await connection();
      const big = "98765432109876543210.0000000001";
      c.reader.advisor = [
        advice(vm("a"), "keep"),
        withExt(advice(vm("a"), "gone"), {
          savingsAmount: big,
          annualSavingsAmount: "0.10000000000000000001",
          savingsCurrency: "EUR",
        }),
      ];
      await c.sync();
      // A complete read without "gone" writes the not-returned marker on the stored row.
      c.reader.advisor = [advice(vm("a"), "keep")];
      await c.sync();
      const gone = (await c.recs()).find((r) => r.external_id?.endsWith("/gone"))!;
      expect(gone.evidence).toHaveProperty("notReturnedSince");
      expect(gone.savings_text).toBe(big);
      expect(gone.annual_text).toBe("0.10000000000000000001");
    });

    it("keeps an unusable amount as evidence with its reason and counts it", async () => {
      const c = await connection();
      c.reader.advisor = [
        withExt(advice(vm("a"), "u1"), { savingsAmount: "15", savingsCurrency: "usd" }),
        withExt(advice(vm("a"), "u2"), { savingsAmount: "-3", savingsCurrency: "USD" }),
        withExt(advice(vm("a"), "u3"), { savingsAmount: "0", savingsCurrency: "USD" }),
      ];
      const outcome = await c.sync();
      expect(outcome.stats.advisor_savings_unusable).toBe(3);
      for (const r of await c.recs()) {
        expect(r).toMatchObject({ savings_text: null, annual_text: null, savings_currency: null });
        expect((r.evidence as { savingsUnusable: unknown[] }).savingsUnusable).toHaveLength(1);
      }
    });

    it("the database refuses a non-positive amount and an amount without a currency", async () => {
      const sql = rawDb();
      try {
        const [client] = await sql<{ id: string }[]>`
          insert into public.clients (organization_id, name) values (${orgId}, 'Checks') returning id`;
        const insert = (savings: string, currency: string | null) => sql`
          insert into public.recommendations (organization_id, client_id, rule_id, title,
            dedupe_key, sources, provider_identity, advisor_savings_amount, savings_currency)
          values (${orgId}, ${client!.id}, 'advisor.cost', 't', ${randomUUID()}, '{advisor}',
            ${randomUUID()}, ${savings}, ${currency})`;
        await expect(insert("0", "USD")).rejects.toMatchObject({ code: "23514" });
        await expect(insert("-1", "USD")).rejects.toMatchObject({ code: "23514" });
        await expect(insert("5", null)).rejects.toMatchObject({ code: "23514" });
        await expect(insert("0.0000001", "USD")).resolves.toBeDefined();
      } finally {
        await sql.end();
      }
    });
  });

  describe("Advisor values as returned", () => {
    it("stores nothing CloudLedger did not receive: impact, solution and category stay null", async () => {
      const c = await connection();
      c.reader.advisor = [
        {
          id: `${vm("a").id}/providers/Microsoft.Advisor/recommendations/bare`,
          properties: { shortDescription: { problem: "Bare" }, impact: "Critical" },
        },
      ];
      await c.sync();
      const [r] = await c.recs();
      expect(r).toMatchObject({
        title: "Bare",
        priority: null,
        recommended_action: null,
        category: null,
        confidence: null,
        rule_id: "advisor.unknown",
        provider_status: null,
        is_current: true,
      });
      expect(r!.explanation).toBe("Bare");
    });
  });

  describe("provider state matrix (OD-C03-18)", () => {
    it("marks not returned only after a complete read, and positive evidence clears it", async () => {
      const c = await connection();
      c.reader.advisor = [advice(vm("a"), "m1"), advice(vm("a"), "m2")];
      await c.sync();
      // Incomplete read that returned only m1: m1 is refreshed, m2 is not marked.
      c.reader.advisor = [advice(vm("a"), "m1")];
      c.reader.advisorReason = "result_truncated";
      const partial = await c.sync();
      expect(partial.capabilityResults.advisor?.status).toBe("partial");
      let [m1, m2] = await c.recs();
      expect(m1!.is_current).toBe(true);
      expect(m2!.evidence).not.toHaveProperty("notReturnedSince");
      // Failed read: nothing changes.
      c.reader.advisorReason = null;
      c.reader.advisor = new AzureApiError(403, "AuthorizationFailed");
      const failed = await c.sync();
      expect(failed.capabilityResults.advisor?.status).toBe("failed");
      expect((await c.recs())[1]!.evidence).not.toHaveProperty("notReturnedSince");
      // Complete read without m2: marked once; workflow unchanged.
      c.reader.advisor = [advice(vm("a"), "m1")];
      await c.sync();
      [m1, m2] = await c.recs();
      expect(m2).toMatchObject({ status: "open", is_current: false });
      expect(m2!.evidence).toHaveProperty("notReturnedSince");
      // Returned again: current again, marker cleared.
      c.reader.advisor = [advice(vm("a"), "m1"), advice(vm("a"), "m2")];
      await c.sync();
      [, m2] = await c.recs();
      expect(m2!.is_current).toBe(true);
      expect(m2!.evidence).not.toHaveProperty("notReturnedSince");
    });

    it("records an ARM-confirmed deletion as a provider fact, without changing the workflow", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("gone", "rg-old")];
      c.reader.advisor = [advice(vm("gone", "rg-old"), "g1")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.advisor = [];
      c.reader.arm.set("rg-old", null);
      await c.sync();
      const [r] = await c.recs();
      expect(r).toMatchObject({ status: "open", is_current: false });
      expect(r!.evidence).toHaveProperty("resourceDeletedAt");
      expect((await c.history(r!.id)).map((h) => h.note)).toContain(
        "The resource was deleted (confirmed by Azure Resource Manager).",
      );
    });

    it("leaves records of a subscription that was not read untouched", async () => {
      const c = await connection();
      c.reader.advisor = [advice(vm("a"), "k1")];
      await c.sync();
      const before = await c.recs();
      await db
        .from("cloud_subscriptions")
        .update({ is_selected: false })
        .eq("client_id", c.clientId);
      await c.sync();
      expect(await c.recs()).toEqual(before);
    });
  });

  describe("identity key parity and fences", () => {
    it("an Advisor id longer than 2,000 characters is reported as not stored, and the others are saved (CX-V1T3-01)", async () => {
      const c = await connection();
      c.reader.advisor = [advice(vm("a"), "ok"), advice(vm("a"), "y".repeat(2001))];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.advisor?.status).toBe("partial");
      expect(outcome.capabilityResults.advisor?.message).toMatch(
        /1 Azure Advisor recommendation\(s\) were not stored: the Microsoft identifier is longer than 2,000 characters/,
      );
      const rows = await c.recs();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.external_id).toMatch(/\/ok$/);
    });

    it("a read with an id that was not stored marks nothing not returned (CX-V1T4-01, I-7)", async () => {
      const c = await connection();
      c.reader.advisor = [advice(vm("a"), "previous")];
      await c.sync();
      c.reader.advisor = [advice(vm("a"), "y".repeat(2001))];
      const partial = await c.sync();
      expect(partial.capabilityResults.advisor?.status).toBe("partial");
      let [previous] = await c.recs();
      expect(previous!.evidence).not.toHaveProperty("notReturnedSince");
      expect(previous!.is_current).toBe(true);
      // A later complete read without it still records the absence.
      c.reader.advisor = [];
      await c.sync();
      [previous] = await c.recs();
      expect(previous!.evidence).toHaveProperty("notReturnedSince");
      expect(previous!.is_current).toBe(false);
    });

    it("the SQL and TypeScript keys agree at 291–301 characters and with mixed case", async () => {
      const sql = rawDb();
      try {
        const base = `/subscriptions/${currentSubscription()}/providers/Microsoft.Advisor/recommendations/`;
        for (let total = 291; total <= 301; total++) {
          const id = base + "X".repeat(total - "advisor:".length - base.length);
          const [row] = await sql<
            { key: string }[]
          >`select private.advisor_identity_key(${id}) as key`;
          expect(row!.key).toBe(advisorIdentityKey(id));
        }
      } finally {
        await sql.end();
      }
    });

    it("a CloudLedger rule or merged record cannot be written as current", async () => {
      const sql = rawDb();
      try {
        const [client] = await sql<{ id: string }[]>`
          insert into public.clients (organization_id, name) values (${orgId}, 'Fence') returning id`;
        for (const sources of ["{cloudledger}", "{advisor,cloudledger}"])
          await expect(
            sql`insert into public.recommendations (organization_id, client_id, rule_id, title,
                  dedupe_key, sources, provider_identity)
                values (${orgId}, ${client!.id}, 'cost.idle', 't', ${randomUUID()}, ${sources},
                  ${randomUUID()})`,
          ).rejects.toMatchObject({ code: "23514" });
        // An Advisor record without a verified identity cannot be current either.
        await expect(
          sql`insert into public.recommendations (organization_id, client_id, rule_id, title,
                dedupe_key, sources)
              values (${orgId}, ${client!.id}, 'advisor.cost', 't', ${randomUUID()}, '{advisor}')`,
        ).rejects.toMatchObject({ code: "23514" });
      } finally {
        await sql.end();
      }
    });

    it("users cannot change Advisor's state", async () => {
      const c = await connection();
      c.reader.advisor = [advice(vm("a"), "p1")];
      await c.sync();
      const [r] = await c.recs();
      const { error } = await owner.client
        .from("recommendations")
        .update({ provider_status: "Dismissed" })
        .eq("id", r!.id);
      expect(error).not.toBeNull();
    });
  });
});
