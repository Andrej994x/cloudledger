import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import { directoryRead, principalName } from "@/lib/domain/directory-read";
import { sealCredential } from "@/lib/encryption/vault";
import { grant, ref, type MockGraph } from "../graph/mock-graph";
import {
  addMember,
  admin,
  createTestUser,
  rawDb,
  TEST_PASSWORD,
  type TestUser,
} from "../integration/helpers";
import { ALL_CONNECTIONS } from "./azure-fixtures";
import {
  azureOf,
  buildMockGraph,
  directoryId,
  GRAPH_CONNECTIONS,
  graphApi,
  graphApp,
  graphSecret,
  HIGH_PERMISSION,
  isShared,
  marker,
  rbacPrincipal,
  SAME_PERSON,
  tenantId,
  TENANTS,
  USERS,
  type TenantKey,
} from "./graph-fixtures";
import {
  mockControl,
  queueJob,
  requireIsolated,
  runWorkers,
  seedOrganizations,
  type Seeded,
} from "./harness";
import { startMockAzure } from "./mock-azure";
import { startMockGraph } from "./mock-graph-server";

/**
 * Microsoft Graph Core in the network-isolated fixture: three organizations, five clients, five
 * Entra tenants and seven Graph connections (one tenant serves three clients in two
 * organizations) beside the five Azure connections, read by three Worker processes at the same
 * time through the production queue, credential decryption, engine and transports. Microsoft is
 * the loopback mock. Client t2c2 uses one application for both (GR-11). This proves isolation and failure handling, not behaviour of the real
 * service. The seeded state is left for tests/isolated/e2e/graph.spec.ts.
 */
requireIsolated();

interface GraphConn {
  client: string;
  tenant: TenantKey;
  orgId: string;
  clientId: string;
  connectionId: string;
}

const db = admin();
const sql = rawDb();
const EVIDENCE: Record<string, unknown> = {};
let seeded: Seeded;
let analyst: TestUser;
let graph: MockGraph;
let azureMock: ReturnType<typeof startMockAzure>;
let graphMock: ReturnType<typeof startMockGraph>;
let azureUrl: string;
let graphUrl: string;
let conns: GraphConn[];

const azureConn = (key: string) =>
  seeded.orgs.flatMap((o) => o.connections).find((c) => c.fixture.key === key)!;
const graphConn = (client: string, tenant: TenantKey) =>
  conns.find((c) => c.client === client && c.tenant === tenant)!;
const work = (n: number) => runWorkers(n, azureUrl, [], { MOCK_GRAPH_URL: graphUrl });

async function states(c: GraphConn) {
  const { data } = await db
    .from("cloud_connections")
    .select("status, status_message, capabilities")
    .eq("id", c.connectionId)
    .single();
  return {
    status: data!.status,
    message: data!.status_message,
    caps: data!.capabilities as Record<string, { status?: string; lastCompleteAt?: string }>,
  };
}

async function namesOf(c: GraphConn) {
  const rows = await sql<{ display_name: string; tenant_id: string }[]>`
    select display_name, tenant_id from public.directory_objects
     where connection_id = ${c.connectionId} order by 1`;
  return rows;
}

beforeAll(async () => {
  await sql`update public.sync_jobs set status = 'cancelled' where status in ('queued','running')`;
  await sql`delete from private.provider_quota_waits`;
  graph = buildMockGraph();
  azureMock = startMockAzure();
  graphMock = startMockGraph(graph);
  azureUrl = `http://127.0.0.1:${await azureMock.ready}`;
  graphUrl = await graphMock.ready;
  seeded = await seedOrganizations();
  analyst = await createTestUser("iso-t2-analyst");
  await addMember(seeded.orgs[1]!.id, analyst, "security_analyst");
  conns = [];
  for (const g of GRAPH_CONNECTIONS) {
    const azure = azureConn(g.client);
    const shared = isShared(g.client, g.tenant);
    if (shared) {
      const { error } = await db
        .from("cloud_connections")
        .update({ shared_application: true })
        .eq("id", azure.connectionId);
      if (error) throw error;
    }
    const { data, error } = await db
      .from("cloud_connections")
      .insert({
        organization_id: azure.orgId,
        client_id: azure.clientId,
        provider: "microsoft_graph",
        display_name: `${marker(g.tenant)} directory`,
        auth_method: "service_principal",
        external_tenant_id: tenantId(g.tenant),
        application_id: graphApp(g.tenant),
        shared_application: shared,
        status: "pending",
      })
      .select("id")
      .single();
    if (error) throw error;
    const sealed = sealCredential(data.id, {
      type: "client_secret",
      clientSecret: graphSecret(g.tenant),
    });
    await sql`insert into private.cloud_credentials
                (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
              values (${data.id}, ${azure.orgId}, ${sealed.keyVersion}, ${sealed.iv},
                      ${sealed.authTag}, ${sealed.ciphertext})`;
    conns.push({ ...g, orgId: azure.orgId, clientId: azure.clientId, connectionId: data.id });
  }
  writeFileSync(
    "/tmp/cloudledger-isolated-graph-state.json",
    JSON.stringify(
      {
        password: TEST_PASSWORD,
        users: {
          t1Owner: seeded.orgs[0]!.owner,
          t2Owner: seeded.orgs[1]!.owner,
          t3Owner: seeded.orgs[2]!.owner,
          t1Restricted: seeded.restricted,
          t2Analyst: analyst,
          t2Finance: seeded.finance,
          t3Viewer: seeded.viewer,
        },
        connections: conns,
        orgs: seeded.orgs.map((o) => ({ key: o.key, id: o.id })),
      },
      (k, v) => (k === "client" && typeof v === "object" ? undefined : v),
    ),
  );
}, 180_000);

afterAll(async () => {
  writeFileSync("/tmp/cloudledger-isolated-graph-evidence.json", JSON.stringify(EVIDENCE, null, 2));
  await Promise.all([azureMock?.close(), graphMock?.close()]);
  await sql.end();
});

describe("GR-A: Azure and Microsoft Graph in one queue", () => {
  it("three Workers read five Azure and seven Graph connections once each", async () => {
    const ids: string[] = [];
    for (const c of ALL_CONNECTIONS)
      ids.push(await queueJob(azureConn(c.connection.key), "full", "initial", 2));
    for (const c of conns) ids.push(await queueJob(c, "identity", "initial", 2));
    const run = await work(3);
    expect(run.stderr).toBe("");
    expect(run.codes).toEqual([0, 0, 0]);
    expect(run.jobs.map((j) => j.jobId).sort()).toEqual([...ids].sort());
    expect(run.jobs.filter((j) => j.status !== "succeeded")).toEqual([]);
    const calls = await mockControl(azureUrl).calls();
    EVIDENCE["GR-A"] = {
      workersUsed: new Set(run.jobs.map((j) => j.workerId)).size,
      graphRequests: graph.calls.length,
      graphMethods: [...new Set(graph.calls.map((c) => c.method))],
      azureRequests: calls.length,
    };
    expect(calls.filter((c) => c.crossTenant)).toEqual([]);
    // Every Graph request was a GET with a token of its own tenant and application.
    expect(new Set(graph.calls.map((c) => `${c.method} ${c.status}`))).toEqual(
      new Set(["GET 200"]),
    );
    for (const c of graph.calls) {
      const t = TENANTS.find((x) => tenantId(x) === c.tenant)!;
      expect(c.app).toBe(graphApp(t));
    }
  }, 300_000);

  it("each connection holds exactly its own tenant, completely", async () => {
    for (const c of conns) {
      const rows = await namesOf(c);
      expect(rows.length).toBeGreaterThan(USERS + 5);
      expect(rows.filter((r) => !r.display_name.startsWith(marker(c.tenant)))).toEqual([]);
      expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([tenantId(c.tenant)]));
      const s = await states(c);
      expect(s.status).toBe("active");
      const { directory_group_members: members, ...others } = s.caps;
      expect(Object.values(others).map((x) => x.status)).toEqual(Array(8).fill("available"));
      // Microsoft's list of the members of one group leaves out service principals, so this is never
      // recorded as a complete read, and it is no failure either.
      expect(members).toEqual({
        status: "partial",
        checkedAt: expect.any(String) as string,
        limitedAt: expect.any(String) as string,
      });
    }
    const [wrong] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.directory_objects o
        join public.cloud_connections c on c.id = o.connection_id
       where o.organization_id <> c.organization_id or o.client_id <> c.client_id
          or o.tenant_id <> c.external_tenant_id`;
    expect(wrong!.n).toBe(0);
  });

  it("relationships belong to their own connection, and a first read is no change", async () => {
    for (const c of conns) {
      const [n] = await sql<Record<string, number>[]>`
        select count(*) filter (where relation = 'group_member')::int as members,
               count(*) filter (where relation = 'application_owner')::int as owners,
               count(*) filter (where relation = 'federated_credential')::int as federated,
               count(*) filter (where relation = 'requested_permission')::int as requested,
               count(*) filter (where relation = 'granted_permission')::int as granted
          from public.directory_links where connection_id = ${c.connectionId}`;
      expect(n).toMatchObject({ members: 2, owners: 1, federated: 1, requested: 1 });
      expect(n!.granted).toBeGreaterThan(0);
    }
    const [wrong] = await sql<{ n: number }[]>`
      select count(*)::int as n from (
        select connection_id, organization_id, client_id from public.directory_links
        union all select connection_id, organization_id, client_id from public.directory_link_reads
        union all select connection_id, organization_id, client_id from public.directory_api_permissions
        union all select connection_id, organization_id, client_id from public.directory_read_results
      ) x join public.cloud_connections c on c.id = x.connection_id
       where x.organization_id <> c.organization_id or x.client_id <> c.client_id`;
    expect(wrong!.n).toBe(0);
    const [changes] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.directory_changes
       where connection_id = any(${conns.map((c) => c.connectionId)}::uuid[])`;
    expect(changes!.n).toBe(0);
  });
});

/** Everything new that holds facts about a directory. */
const TABLES = [
  "directory_objects",
  "directory_links",
  "directory_link_reads",
  "directory_api_permissions",
  "directory_read_results",
] as const;

describe("GR-B: who sees which directory", () => {
  const visible = async (u: TestUser) => {
    const seen = await Promise.all(
      TABLES.map(async (table) => {
        const { data, error } = await u.client.from(table).select("connection_id").limit(1000);
        // An error must not pass as "sees nothing".
        expect(error, table).toBeNull();
        return [...new Set((data ?? []).map((r) => r.connection_id))].sort();
      }),
    );
    // Every table answers the same.
    for (const s of seen) expect(s).toEqual(seen[0]);
    return seen[0]!;
  };
  const idsOf = (list: GraphConn[]) => list.map((c) => c.connectionId).sort();

  it("owners their organization, a restricted engineer one client, Finance and Viewer nothing", async () => {
    const [t1, t2, t3] = seeded.orgs;
    const inOrg = (id: string) => idsOf(conns.filter((c) => c.orgId === id));
    expect(await visible(t1!.owner)).toEqual(inOrg(t1!.id));
    expect(await visible(t2!.owner)).toEqual(inOrg(t2!.id));
    expect(await visible(t3!.owner)).toEqual(inOrg(t3!.id));
    expect(await visible(analyst)).toEqual(inOrg(t2!.id));
    // Client Alpha only: the copy of tenant A1 that Client Beta holds stays hidden.
    expect(await visible(seeded.restricted)).toEqual([graphConn("t1c1", "a1").connectionId]);
    expect(await visible(seeded.finance)).toEqual([]);
    expect(await visible(seeded.viewer)).toEqual([]);
  });

  it("manipulated connection, client and organization ids return nothing", async () => {
    const target = graphConn("t2c2", "a1");
    // The same tenant is connected in the attacker's own organization; it opens nothing here.
    for (const u of [seeded.orgs[0]!.owner, seeded.restricted, seeded.finance, seeded.viewer]) {
      const search = await u.client.rpc("directory_search", {
        p_connection: target.connectionId,
        p_type: "user",
        p_query: "",
        p_filter: "returned",
        p_limit: 50,
        p_offset: 0,
      });
      expect(search).toMatchObject({ data: null, error: null });
      const names = await u.client.rpc("directory_names", {
        p_client: target.clientId,
        p_object_ids: [rbacPrincipal(azureOf("a1").subscriptions[0]!.id)],
      });
      expect(names).toMatchObject({ data: [], error: null });
      const relations = await u.client.rpc("directory_relations", {
        p_connection: target.connectionId,
        p_relation: "group_member",
        p_object_id: directoryId("a1", 201),
      });
      expect(relations).toMatchObject({ data: null, error: null });
      const object = await u.client.rpc("directory_object", {
        p_connection: target.connectionId,
        p_type: "user",
        p_object_id: SAME_PERSON,
      });
      expect(object).toMatchObject({ data: null, error: null });
      for (const f of ["directory_summary", "directory_checks"] as const) {
        const all = await u.client.rpc(f, { p_org: target.orgId });
        expect(all.error).toBeNull();
        expect(JSON.stringify(all.data)).not.toContain(target.connectionId);
      }
      for (const [f, more] of [
        ["directory_expired_applications", {}],
        ["directory_change_list", {}],
        ["directory_application_search", { p_query: "Portal" }],
        ["directory_findings", { p_check: "expiring", p_connection: target.connectionId }],
      ] as const) {
        const all = await u.client.rpc(f, { p_org: target.orgId, ...more } as never);
        expect(all.error, f).toBeNull();
        expect(JSON.stringify(all.data), f).not.toContain(target.connectionId);
        expect(JSON.stringify(all.data), f).not.toContain(marker("a1"));
      }
    }
  });

  it("a member with the same id in every tenant has the name of the opened directory", async () => {
    for (const org of seeded.orgs)
      for (const c of conns.filter((x) => x.orgId === org.id)) {
        const { data, error } = await org.owner.client.rpc("directory_relations", {
          p_connection: c.connectionId,
          p_relation: "group_member",
          p_object_id: directoryId(c.tenant, 201),
        });
        expect(error).toBeNull();
        const { rows } = data as { rows: { target_id: string; display_name: string | null }[] };
        expect(rows.find((r) => r.target_id === SAME_PERSON)).toMatchObject({
          display_name: `${marker(c.tenant)} Person1`,
        });
      }
  });

  it("Azure principals get the name of their own tenant, never of another with the same id", async () => {
    for (const org of seeded.orgs) {
      const repo = new LiveRepository(org.owner.client as never, org.id, org.owner.id);
      const graphs = await repo.listGraphConnections(null);
      const azure = await repo.listConnections(null);
      for (const c of org.connections) {
        const own = TENANTS.find((t) => tenantId(t) === c.fixture.tenantId)!;
        const principal = rbacPrincipal(c.fixture.subscriptions[0]!.id);
        const names = await repo.directoryNames(c.clientId, [principal]);
        const found = principalName(
          { id: principal, type: "ServicePrincipal" },
          azure.find((a) => a.id === c.connectionId)!,
          graphs.filter((g) => g.clientId === c.clientId),
          names,
          new Date(),
          48,
        );
        expect(found).toMatchObject({ kind: "name", name: `${marker(own)} Deployment` });
      }
    }
  });
});

describe("GR-C: one tenant's failure", () => {
  it("a revoked secret, a throttled list and a refused list stay where they happened", async () => {
    const before = new Map(
      await Promise.all(conns.map(async (c) => [c.connectionId, await namesOf(c)] as const)),
    );
    graph.tenants.get(tenantId("a2"))!.apps[graphApp("a2")]!.signIn = "removed";
    graph.fault(tenantId("b1"), "users", {
      status: 429,
      code: "TooManyRequests",
      retryAfterSeconds: 600,
    });
    graph.tenants.get(tenantId("c1"))!.apps[graphApp("c1")]!.permissions = [
      "User.ReadBasic.All",
      "Application.Read.All",
    ];
    for (const c of ALL_CONNECTIONS)
      await queueJob(azureConn(c.connection.key), "full", "manual", 0);
    for (const c of conns) await queueJob(c, "identity", "manual", 0);
    const run = await work(3);
    expect(run.codes).toEqual([0, 0, 0]);
    const status = new Map<string, string>();
    for (const j of run.jobs) {
      const { data } = await db
        .from("sync_jobs")
        .select("connection_id, kind")
        .eq("id", j.jobId!)
        .single();
      status.set(`${data!.kind}:${data!.connection_id}`, j.status!);
    }
    EVIDENCE["GR-C"] = Object.fromEntries(
      conns.map((c) => [`${c.client}/${c.tenant}`, status.get(`identity:${c.connectionId}`)]),
    );
    const of = (c: GraphConn) => status.get(`identity:${c.connectionId}`);
    expect(of(graphConn("t1c2", "a2"))).toBe("failed");
    expect(of(graphConn("t2c1", "b1"))).toBe("partial");
    expect(of(graphConn("t3c1", "c1"))).toBe("partial");
    for (const c of conns.filter((x) => x.tenant === "a1" || x.tenant === "b2"))
      expect(of(c)).toBe("succeeded");
    // Azure of the same clients did not notice.
    for (const c of ALL_CONNECTIONS)
      expect(status.get(`full:${azureConn(c.connection.key).connectionId}`)).toBe("succeeded");
    // Nothing was lost or marked as no longer returned.
    for (const c of conns) expect(await namesOf(c)).toEqual(before.get(c.connectionId));
    const [refusedLinks] = await sql<{ members: number; changes: number }[]>`
      select (select count(*) from public.directory_links
               where relation = 'group_member' and connection_id = ${graphConn("t3c1", "c1").connectionId})::int as members,
             (select count(*) from public.directory_changes
               where connection_id = any(${conns.map((c) => c.connectionId)}::uuid[]))::int as changes`;
    expect(refusedLinks).toEqual({ members: 2, changes: 0 });
    const [missing] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.directory_objects
       where connection_id = any(${conns.map((c) => c.connectionId)}::uuid[])
         and not_returned_since is not null`;
    expect(missing!.n).toBe(0);
    const repo = new LiveRepository(
      seeded.orgs[2]!.owner.client as never,
      seeded.orgs[2]!.id,
      seeded.orgs[2]!.owner.id,
    );
    const [refused] = await repo.listGraphConnections(null);
    expect(directoryRead(refused!, "group", new Date(), 48)).toMatchObject({
      denied: true,
      hasCompleteRead: true,
    });
    expect((await states(graphConn("t1c2", "a2"))).status).toBe("error");
  }, 300_000);

  it("recovers with the next read; the refused list stays for the browser check", async () => {
    graph.tenants.get(tenantId("a2"))!.apps[graphApp("a2")]!.signIn = undefined;
    graph.fault(tenantId("b1"), "users", null);
    // The ten minutes Microsoft asked for have passed, for the tenant and for every list that
    // waited for them, the postponed ones included.
    await sql`delete from private.provider_quota_waits`;
    await sql`
      update public.cloud_connections
         set capabilities = (
           select jsonb_object_agg(k, case when v ? 'waitUntil'
                    then jsonb_set(v, '{waitUntil}', to_jsonb('2020-01-01T00:00:00Z'::text))
                    else v end)
             from jsonb_each(capabilities) e(k, v))
       where id = ${graphConn("t2c1", "b1").connectionId}`;
    await sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`;
    // One tenant changes: an application loses its only owner, another gets a wide permission.
    const a1 = graph.tenants.get(tenantId("a1"))!;
    a1.applications[0]!.owners = [];
    a1.groups[1]!.members = [ref("user", SAME_PERSON)];
    (a1.servicePrincipals[0]!.appRoleAssignments as unknown[]).push(
      grant(graphApi("a1"), "Microsoft Graph", HIGH_PERMISSION.id),
    );
    for (const c of conns) await queueJob(c, "identity", "manual", 0);
    const run = await work(2);
    expect(run.codes).toEqual([0, 0]);
    expect(run.jobs.filter((j) => j.status === "succeeded").length).toBe(conns.length - 1);
    for (const c of conns.filter((x) => x.tenant !== "c1"))
      expect((await states(c)).status).toBe("active");
  }, 300_000);

  it("a change of one tenant is in the history of its connections only, each for its client", async () => {
    const rows = await sql<{ connection_id: string; client_id: string; what: string }[]>`
      select connection_id, client_id, concat_ws(' ', area, action, high_impact, details ->> 'added', details ->> 'removed') as what
        from public.directory_changes
       where connection_id = any(${conns.map((c) => c.connectionId)}::uuid[]) order by 1, 3`;
    // Members of a group are one entry with the numbers, never one per person.
    const expected = ["granted_permission added t", "member changed f 1 0", "owner removed f"];
    for (const c of conns) {
      const own = rows.filter((r) => r.connection_id === c.connectionId);
      expect(
        own.map((r) => r.what),
        `${c.client}/${c.tenant}`,
      ).toEqual(c.tenant === "a1" ? expected : []);
      expect(own.every((r) => r.client_id === c.clientId)).toBe(true);
    }
    const seenBy = async (u: TestUser) => {
      const { data, error } = await u.client.from("directory_changes").select("connection_id");
      expect(error).toBeNull();
      return [...new Set((data ?? []).map((r) => r.connection_id))].sort();
    };
    expect(await seenBy(seeded.restricted)).toEqual([graphConn("t1c1", "a1").connectionId]);
    expect(await seenBy(seeded.orgs[1]!.owner)).toEqual([graphConn("t2c2", "a1").connectionId]);
    for (const u of [seeded.finance, seeded.viewer, seeded.orgs[2]!.owner])
      expect(await seenBy(u)).toEqual([]);

    // Notices reach those who may see that client's directory, once each.
    const notices = async (u: TestUser) => {
      const { data, error } = await u.client
        .from("notifications")
        .select("client_id, title")
        .in("category", ["identity_alert"]);
      expect(error).toBeNull();
      return (data ?? []).map((n) => n.client_id);
    };
    const restricted = await notices(seeded.restricted);
    expect(restricted.length).toBeGreaterThan(0);
    expect(new Set(restricted)).toEqual(new Set([graphConn("t1c1", "a1").clientId]));
    for (const u of [seeded.finance, seeded.viewer]) expect(await notices(u)).toEqual([]);
    EVIDENCE["GR-C history"] = { rows: rows.length, restricted: restricted.length };
  });
});

describe("GR-D: one application for Azure and Microsoft Graph (GR-11)", () => {
  const connection = async (id: string) =>
    (await db.from("cloud_connections").select("*").eq("id", id).single()).data!;

  it("each service was read with its own sealed copy of one secret", async () => {
    const ids = [graphConn("t2c2", "b2").connectionId, azureConn("t2c2").connectionId];
    const [g, a] = [await connection(ids[0]!), await connection(ids[1]!)];
    expect([a.application_id, a.external_tenant_id]).toEqual([
      g.application_id,
      g.external_tenant_id,
    ]);
    const stored = await sql<{ ciphertext: string }[]>`
      select ciphertext from private.cloud_credentials where connection_id = any(${ids}::uuid[])`;
    expect(new Set(stored.map((s) => s.ciphertext)).size).toBe(2);
    expect([a.status, g.status]).toEqual(["active", "active"]);
  });

  it.each(["graph", "azure"] as const)(
    "disconnecting %s in separate Worker processes does not stop the other",
    async (side) => {
      const owner = seeded.orgs[1]!.owner;
      const g = graphConn("t2c2", "b2");
      const a = azureConn("t2c2");
      const [off, on] = side === "graph" ? [g, a] : [a, g];
      const [offKind, onKind] =
        side === "graph" ? (["identity", "full"] as const) : (["full", "identity"] as const);
      const names = await namesOf(g);
      const stopped = await queueJob(off, offKind, "manual", 0);
      const kept = await queueJob(on, onKind, "manual", 0);
      const { error } = await owner.client.rpc("revoke_connection_access", {
        p_connection_id: off.connectionId,
      });
      expect(error).toBeNull();
      const run = await work(2);
      expect(run.codes).toEqual([0, 0]);
      expect(run.jobs.map((j) => [j.jobId, j.status])).toEqual([[kept, "succeeded"]]);
      const { data: job } = await db.from("sync_jobs").select("status").eq("id", stopped).single();
      expect(job!.status).toBe("cancelled");
      expect((await connection(on.connectionId)).status).toBe("active");
      expect((await connection(off.connectionId)).status).toBe("disabled");
      expect(await namesOf(g)).toEqual(names);

      // Resumed with the secret the application still has; its data was kept.
      const [source] = await sql<{ revision: number }[]>`
        select revision::int from private.cloud_credentials
         where connection_id = ${on.connectionId}`;
      const sealed = sealCredential(off.connectionId, {
        type: "client_secret",
        clientSecret: graphSecret("b2"),
      });
      const resumed = await owner.client.rpc("connect_shared_application", {
        p_source: on.connectionId,
        p_source_revision: source!.revision,
        p_id: off.connectionId,
        p_display_name: "ignored",
        p_key_version: sealed.keyVersion,
        p_iv: sealed.iv,
        p_auth_tag: sealed.authTag,
        p_ciphertext: sealed.ciphertext,
      });
      expect(resumed.error).toBeNull();
      const again = await queueJob(off, offKind, "manual", 0);
      const second = await work(1);
      expect(second.jobs.map((j) => [j.jobId, j.status])).toEqual([[again, "succeeded"]]);
      expect((await connection(off.connectionId)).status).toBe("active");
    },
    300_000,
  );
});
