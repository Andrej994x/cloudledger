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
 * One App Registration for both services on a database that already holds connections (GR-11).
 * Run only through `node scripts/test-stack.mjs upgrade <version> pnpm exec vitest run --project
 * integration tests/integration/upgrade-shared-application.test.ts`, with <version>
 *   20261224000100: the schema before Microsoft Graph Core (an Azure customer), and
 *   20261225000100: Graph Core with an application for each service.
 * Other integration runs skip this file. Synthetic data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const GRAPH = "20261225000100";
const SHARED = "20261225000200";
const STATE = join(tmpdir(), "cloudledger-upgrade-shared-state.json");

interface State {
  email: string;
  totp: { factorId: string; secret: string };
  /** An Azure connection without Graph; and one next to a Graph connection of its own. */
  azureId: string;
  otherAzureId: string;
  graphId: string | null;
  jobs: unknown;
  credentials: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const db = admin();
afterAll(() => sql.end());
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const jobs = () =>
  sql`select to_jsonb(j) - 'scoped' as j from public.sync_jobs j order by id`.then(plain);
const credentials = (without: string[] = []) =>
  sql`select to_jsonb(c) as c from private.cloud_credentials c
       where connection_id <> all(${without}::uuid[]) order by connection_id`.then(plain);

describe.runIf(PHASE === "seed")("shared application upgrade: seed", () => {
  it("holds separate connections with credentials and queued jobs", async () => {
    const applied = await appliedMigrations(sql);
    expect(applied).not.toContain(SHARED);
    const owner = await createTestUser("shared-upgrade-owner");
    const org = await createOrg(owner, "Shared upgrade customer");
    const first = await seedEstate(org, "Shared upgrade Azure only");
    const second = await seedEstate(org, "Shared upgrade two applications");
    let graphId: string | null = null;
    if (applied.includes(GRAPH)) {
      const { data: azure } = await db
        .from("cloud_connections")
        .select("external_tenant_id")
        .eq("id", second.connectionId)
        .single();
      const { data, error } = await db
        .from("cloud_connections")
        .insert({
          organization_id: org,
          client_id: second.clientId,
          provider: "microsoft_graph",
          display_name: "Own application",
          auth_method: "service_principal",
          external_tenant_id: azure!.external_tenant_id,
          application_id: randomUUID(),
          status: "active",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      graphId = data!.id;
      await storeFixtureCredential(org, graphId);
    }
    for (const j of [
      { kind: "full", trigger: "scheduled" },
      { kind: "costs", trigger: "retry", retry_capabilities: ["costs"] },
    ]) {
      const { error } = await db.from("sync_jobs").insert({
        organization_id: org,
        client_id: first.clientId,
        connection_id: first.connectionId,
        status: "queued",
        ...j,
      });
      expect(error).toBeNull();
    }
    const state: State = {
      email: owner.email,
      totp: owner.totp!,
      azureId: first.connectionId,
      otherAzureId: second.connectionId,
      graphId,
      jobs: await jobs(),
      credentials: await credentials(),
      snapshot: await snapshotTables(sql),
    };
    expect(state.credentials).toHaveLength(graphId ? 3 : 2);
    writeFileSync(STATE, JSON.stringify(state));
  }, 60_000);
});

describe.runIf(PHASE === "verify")("shared application upgrade: verify", () => {
  const s = PHASE === "verify" ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null!;

  it("changes no row, credential or job, and no connection counts as shared", async () => {
    expect(await appliedMigrations(sql)).toContain(SHARED);
    expect(changedTables(s.snapshot, await snapshotTables(sql, s.snapshot.columns))).toEqual([]);
    expect(await credentials()).toEqual(s.credentials);
    expect(await jobs()).toEqual(s.jobs);
    const [n] = await sql`select count(*)::int as n from public.cloud_connections
                           where shared_application`;
    expect(n).toEqual({ n: 0 });
  });

  it("adds Graph to the earlier Azure connection and touches nothing else", async () => {
    const owner = await signInAal1({ email: s.email });
    await verifyTotp(owner, s.totp);
    const connection = async (id: string) =>
      (await db.from("cloud_connections").select("*").eq("id", id).single()).data!;
    const before = await connection(s.azureId);
    const [stored] = await sql<{ revision: number }[]>`
      select revision::int from private.cloud_credentials where connection_id = ${s.azureId}`;
    const id = randomUUID();
    const args = {
      p_source: s.azureId,
      p_source_revision: stored!.revision,
      p_id: id,
      p_display_name: "Added after the upgrade",
      p_key_version: 1,
      p_iv: "iv",
      p_auth_tag: "tag",
      p_ciphertext: "copy",
    };
    const added = await owner.rpc("connect_shared_application", args);
    expect(added).toMatchObject({ error: null, data: id });
    expect(await connection(id)).toMatchObject({
      provider: "microsoft_graph",
      status: "pending",
      shared_application: true,
      application_id: before.application_id,
      external_tenant_id: before.external_tenant_id,
    });
    const after = await connection(s.azureId);
    expect({ ...after, updated_at: "" }).toEqual({
      ...before,
      updated_at: "",
      shared_application: true,
    });
    expect(await credentials([id])).toEqual(s.credentials);
    expect(await jobs()).toEqual(s.jobs);

    // Two applications of another client stay two: each secret is still replaced on its own.
    if (s.graphId) {
      const own = await owner.rpc("replace_connection_credential", {
        p_connection_id: s.graphId,
        p_key_version: 1,
        p_iv: "iv",
        p_auth_tag: "tag",
        p_ciphertext: "own",
      });
      expect(own.error).toBeNull();
      expect((await connection(s.otherAzureId)).shared_application).toBe(false);
    }
  });
});
