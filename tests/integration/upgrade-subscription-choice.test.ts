import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import {
  admin,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  signInAal1,
  storeFixtureCredential,
  verifyTotp,
} from "./helpers";
import { ScriptedReader, setSubscription } from "./scripted-reader";
import { appliedMigrations, changedTables, snapshotTables, type Snapshot } from "./upgrade-helpers";

/**
 * The choice of subscriptions on a database that already holds connections, selections, credentials
 * and queued jobs. Run only through `node scripts/test-stack.mjs upgrade 20261225000300 pnpm exec
 * vitest run --project integration tests/integration/upgrade-subscription-choice.test.ts`; other
 * integration runs skip this file. Synthetic data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const CHOICE = "20261226000100";
const STATE = join(tmpdir(), "cloudledger-upgrade-choice-state.json");

interface State {
  email: string;
  totp: { factorId: string; secret: string };
  connectionId: string;
  /** A connection whose first synchronization was queued before any subscription was stored. */
  freshId: string;
  job: string;
  jobs: unknown;
  credentials: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const db = admin();
afterAll(() => sql.end());
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const jobs = () => sql`select to_jsonb(j) as j from public.sync_jobs j order by id`.then(plain);
const credentials = () =>
  sql`select to_jsonb(c) as c from private.cloud_credentials c order by connection_id`.then(plain);

describe.runIf(PHASE === "seed")("subscription choice upgrade: seed", () => {
  it("holds selected, excluded and twice read subscriptions, credentials and queued jobs", async () => {
    expect(await appliedMigrations(sql)).not.toContain(CHOICE);
    const owner = await createTestUser("choice-upgrade-owner");
    const org = await createOrg(owner, "Choice upgrade customer");
    const estate = await seedEstate(org, "Choice upgrade client");
    const connection = (display_name: string, provider: string) =>
      db
        .from("cloud_connections")
        .insert({
          organization_id: org,
          client_id: estate.clientId,
          provider,
          display_name,
          auth_method: "service_principal",
          external_tenant_id: randomUUID(),
          application_id: randomUUID(),
          status: "active",
        })
        .select("id")
        .single();
    const [second, graph] = [
      await connection("Reads the same subscription", "azure"),
      await connection("Organization directory", "microsoft_graph"),
    ];
    if (second.error ?? graph.error) throw second.error ?? graph.error;
    const fresh = await connection("Not read yet", "azure");
    if (fresh.error) throw fresh.error;
    await storeFixtureCredential(org, fresh.data.id);
    await storeFixtureCredential(org, graph.data!.id);
    const { data: first } = await db
      .from("cloud_subscriptions")
      .select("external_id")
      .eq("connection_id", estate.connectionId)
      .single();
    const added = await db.from("cloud_subscriptions").insert(
      [
        { connection_id: estate.connectionId, external_id: randomUUID(), is_selected: false },
        { connection_id: second.data!.id, external_id: first!.external_id, is_selected: true },
      ].map((s, i) => ({
        organization_id: org,
        client_id: estate.clientId,
        provider: "azure",
        display_name: `Earlier ${i + 1}`,
        ...s,
      })) as never,
    );
    if (added.error) throw added.error;
    let job = "";
    for (const j of [
      { connection_id: estate.connectionId, kind: "full", trigger: "initial" },
      {
        connection_id: estate.connectionId,
        kind: "costs",
        trigger: "retry",
        retry_capabilities: ["costs"],
      },
      { connection_id: graph.data!.id, kind: "identity", trigger: "scheduled" },
      { connection_id: fresh.data.id, kind: "full", trigger: "initial" },
    ]) {
      const { data, error } = await db
        .from("sync_jobs")
        .insert({ organization_id: org, client_id: estate.clientId, status: "queued", ...j })
        .select("id")
        .single();
      if (error) throw error;
      job ||= data.id;
    }
    const state: State = {
      email: owner.email,
      totp: owner.totp!,
      connectionId: estate.connectionId,
      freshId: fresh.data.id,
      job,
      jobs: await jobs(),
      credentials: await credentials(),
      snapshot: await snapshotTables(sql),
    };
    writeFileSync(STATE, JSON.stringify(state));
  }, 60_000);
});

describe.runIf(PHASE === "verify")("subscription choice upgrade: verify", () => {
  const s = PHASE === "verify" ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null!;

  it("changes no row, selection, credential or job", async () => {
    expect(await appliedMigrations(sql)).toContain(CHOICE);
    expect(changedTables(s.snapshot, await snapshotTables(sql, s.snapshot.columns))).toEqual([]);
    expect(await credentials()).toEqual(s.credentials);
    expect(await jobs()).toEqual(s.jobs);
  });

  it("says that nothing about the earlier decisions or tenants is recorded", async () => {
    const { data } = await db.from("cloud_subscriptions").select("choice, tenant_id");
    expect(data!.length).toBeGreaterThanOrEqual(3);
    for (const r of data!) expect(r).toEqual({ choice: "earlier", tenant_id: null });
    const { data: rules } = await db.from("cloud_connections").select("new_subscriptions");
    for (const r of rules!) expect(r).toEqual({ new_subscriptions: "ask" });
  });

  it("the earlier worker gets no job and changes none", async () => {
    // 4 is from before this migration, 6 was replaced by 7, and 8 is a version the database does not know.
    for (const p_contract of [4, 6, 8]) {
      const { error } = await db.rpc("claim_sync_job", { p_worker: "old", p_contract });
      expect(error?.code).toBe("22023");
    }
    expect(await jobs()).toEqual(s.jobs);
  });

  it("an existing connection goes on without a new choice, and can still be changed", async () => {
    const owner = await signInAal1({ email: s.email });
    await verifyTotp(owner, s.totp);
    // The queued job is returned: nothing waits and nothing is added.
    const asked = await owner.rpc("request_sync", { p_connection_id: s.connectionId });
    expect(asked).toMatchObject({ error: null, data: s.job });
    expect(await jobs()).toEqual(s.jobs);
    const rows = async () =>
      (
        await db
          .from("cloud_subscriptions")
          .select("id, choice, is_selected")
          .eq("connection_id", s.connectionId)
          .order("is_selected")
      ).data!;
    const [excluded, monitored] = await rows();
    // One that was read twice before may stay: only a new inclusion is refused.
    const { error } = await owner.rpc("choose_subscriptions", {
      p_connection_id: s.connectionId,
      p_seen: { [excluded!.id]: "excluded", [monitored!.id]: "monitored" },
      p_seen_new_subscriptions: "ask",
      p_monitored: [monitored!.id],
      p_new_subscriptions: "ask",
    });
    expect(error).toBeNull();
    expect((await rows()).map((r) => `${r.choice}:${r.is_selected}`)).toEqual([
      "person:false",
      "person:true",
    ]);
    expect(await jobs()).toEqual(s.jobs);
  });

  /** The worker's own engine on a job that was queued before the migration. */
  async function runQueued(connectionId: string, reader: ScriptedReader) {
    const { data: job } = await db
      .from("sync_jobs")
      .update({ status: "running", attempts: 1 })
      .eq("connection_id", connectionId)
      .eq("kind", "full")
      .eq("status", "queued")
      .select("*")
      .single();
    const outcome = await runSyncJob(job!, { db, provider: new AzureProvider(reader) });
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job!.id);
    return outcome;
  }
  const subscriptionsOf = async (connectionId: string) =>
    (
      await db
        .from("cloud_subscriptions")
        .select("external_id, choice, is_selected")
        .eq("connection_id", connectionId)
    ).data!;
  async function readerOf(connectionId: string, ...ids: string[]) {
    const { data } = await db
      .from("cloud_connections")
      .select("external_tenant_id")
      .eq("id", connectionId)
      .single();
    setSubscription(ids[0]!);
    const reader = new ScriptedReader();
    reader.tenantId = data!.external_tenant_id!;
    reader.scopeFilter = true;
    reader.extraSubscriptions = ids.slice(1);
    return reader;
  }

  it("a queued synchronization reads what was monitored; one found now waits", async () => {
    const kept = (await subscriptionsOf(s.connectionId)).find((r) => r.is_selected)!.external_id;
    const added = randomUUID();
    const reader = await readerOf(s.connectionId, kept, added);
    await runQueued(s.connectionId, reader);
    expect(new Set(reader.graphCalls.flatMap(([, subs]) => subs))).toEqual(new Set([kept]));
    const after = await subscriptionsOf(s.connectionId);
    expect(after.find((r) => r.external_id === kept)!.is_selected).toBe(true);
    expect(after.find((r) => r.external_id === added)).toMatchObject({
      choice: "waiting",
      is_selected: false,
    });
  }, 30_000);

  it("a first synchronization queued before any subscription was stored reads only the list", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const reader = await readerOf(s.freshId, a, b);
    await runQueued(s.freshId, reader);
    expect(reader.graphCalls).toEqual([]);
    expect(reader.costWindows).toEqual([]);
    expect((await subscriptionsOf(s.freshId)).map((r) => `${r.choice}:${r.is_selected}`)).toEqual([
      "waiting:false",
      "waiting:false",
    ]);
  }, 30_000);
});
