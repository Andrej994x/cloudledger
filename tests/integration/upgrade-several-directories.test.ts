import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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
import { appliedMigrations, changedTables, snapshotTables, type Snapshot } from "./upgrade-helpers";

/**
 * Several directories of one client on a database that already holds an Azure and a Microsoft
 * Graph connection with queued jobs. Run only through `node scripts/test-stack.mjs upgrade
 * 20261225000200 pnpm exec vitest run --project integration
 * tests/integration/upgrade-several-directories.test.ts`; other integration runs skip this file.
 * Synthetic data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const SEVERAL = "20261225000300";
const STATE = join(tmpdir(), "cloudledger-upgrade-directories-state.json");

interface State {
  email: string;
  totp: { factorId: string; secret: string };
  clientId: string;
  azureId: string;
  graphId: string;
  jobs: unknown;
  credentials: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const db = admin();
afterAll(() => sql.end());
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const jobs = () => sql`select to_jsonb(j) as j from public.sync_jobs j order by id`.then(plain);
const credentials = (without: string[] = []) =>
  sql`select to_jsonb(c) as c from private.cloud_credentials c
       where connection_id <> all(${without}::uuid[]) order by connection_id`.then(plain);

describe.runIf(PHASE === "seed")("several directories upgrade: seed", () => {
  it("holds one Azure and one Graph connection with credentials and queued jobs", async () => {
    expect(await appliedMigrations(sql)).not.toContain(SEVERAL);
    const owner = await createTestUser("directories-upgrade-owner");
    const org = await createOrg(owner, "Directories upgrade customer");
    const estate = await seedEstate(org, "Directories upgrade client");
    const { data: azure } = await db
      .from("cloud_connections")
      .select("external_tenant_id")
      .eq("id", estate.connectionId)
      .single();
    const graph = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: estate.clientId,
        provider: "microsoft_graph",
        display_name: "Organization directory",
        auth_method: "service_principal",
        external_tenant_id: azure!.external_tenant_id,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (graph.error) throw graph.error;
    await storeFixtureCredential(org, graph.data.id);
    for (const j of [
      { connection_id: estate.connectionId, kind: "full", trigger: "scheduled" },
      {
        connection_id: estate.connectionId,
        kind: "costs",
        trigger: "retry",
        retry_capabilities: ["costs"],
      },
      { connection_id: graph.data.id, kind: "identity", trigger: "scheduled" },
    ]) {
      const { error } = await db
        .from("sync_jobs")
        .insert({ organization_id: org, client_id: estate.clientId, status: "queued", ...j });
      expect(error).toBeNull();
    }
    const state: State = {
      email: owner.email,
      totp: owner.totp!,
      clientId: estate.clientId,
      azureId: estate.connectionId,
      graphId: graph.data.id,
      jobs: await jobs(),
      credentials: await credentials(),
      snapshot: await snapshotTables(sql),
    };
    writeFileSync(STATE, JSON.stringify(state));
  }, 60_000);
});

describe.runIf(PHASE === "verify")("several directories upgrade: verify", () => {
  const s = PHASE === "verify" ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null!;
  const scope = (id: string) => db.rpc("check_worker_scope", { p_connection_id: id });

  it("changes no row, credential or job", async () => {
    expect(await appliedMigrations(sql)).toContain(SEVERAL);
    expect(changedTables(s.snapshot, await snapshotTables(sql, s.snapshot.columns))).toEqual([]);
    expect(await credentials()).toEqual(s.credentials);
    expect(await jobs()).toEqual(s.jobs);
  });

  it("a further directory joins; the earlier connections, jobs and secrets stay as they were", async () => {
    const connection = async (id: string) =>
      (await db.from("cloud_connections").select("*").eq("id", id).single()).data!;
    const before = [await connection(s.azureId), await connection(s.graphId)];
    const owner = await signInAal1({ email: s.email });
    await verifyTotp(owner, s.totp);
    const id = randomUUID();
    const added = await owner.rpc("create_graph_connection", {
      p_id: id,
      p_client: s.clientId,
      p_display_name: "Customer directory",
      p_tenant_id: randomUUID(),
      p_application_id: randomUUID(),
      p_key_version: 1,
      p_iv: "iv",
      p_auth_tag: "tag",
      p_ciphertext: "ct",
    });
    expect(added.error).toBeNull();
    // Each can now be read by itself, the earlier ones included.
    for (const c of [s.azureId, s.graphId, id]) expect((await scope(c)).error).toBeNull();
    expect([await connection(s.azureId), await connection(s.graphId)]).toEqual(before);
    expect(await credentials([id])).toEqual(s.credentials);
    expect(await jobs()).toEqual(s.jobs);
  });
});
