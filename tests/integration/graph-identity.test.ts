import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AzureThrottledError } from "@/lib/cloud/providers/azure/transport";
import { LiveRepository } from "@/lib/data/live-repository";
import { directoryRead, principalName } from "@/lib/domain/directory-read";
import {
  DIRECTORY_RESOURCE_TYPES,
  linkedDirectories,
  unconnectedDirectories,
} from "@/lib/domain/customer-directories";
import { IDENTITY_CAPABILITIES } from "@/lib/domain/directory";
import { sealCredential } from "@/lib/encryption/vault";
import { createGraphReaderFactory } from "@/lib/sync/graph-reader";
import { processNextJob } from "@/lib/sync/worker";
import {
  application,
  certificate,
  group,
  MockGraph,
  REQUIRED,
  secret,
  servicePrincipal,
  user,
} from "../graph/mock-graph";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  leaseClient,
  rawDb,
  type TestUser,
} from "./helpers";
import { ScriptedReader, setSubscription, vm } from "./scripted-reader";

/**
 * Microsoft Graph Core through the production worker, reader, transport and stored credential,
 * against the disposable database and a synthetic Microsoft Graph (tests/graph/mock-graph.ts):
 * two organizations, four clients, three tenants, one tenant shared by three clients. No request
 * leaves this process for Microsoft, and nothing here verifies the real service.
 */

const T1 = "c1000000-0000-4000-8000-000000000001";
const T2 = "c1000000-0000-4000-8000-000000000002";
const T3 = "c1000000-0000-4000-8000-000000000003";
const APP = "c1a00000-0000-4000-8000-000000000001";
const APP2 = "c1a00000-0000-4000-8000-000000000002";
/** The same object id in two tenants, as an attacker or coincidence could produce. */
const SHARED_ID = "c1b00000-0000-4000-8000-000000000001";
const id = (n: number) => `c1b00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

const db = admin();
const sql = rawDb();
const graph = new MockGraph();
const logs: string[] = [];
const waits: number[] = [];

interface Conn {
  orgId: string;
  clientId: string;
  id: string;
  tenant: string;
}
let owner1: TestUser;
let owner2: TestUser;
let viewer: TestUser;
let restricted: TestUser;
let org1: string;
let org2: string;
let a1: Conn; // org 1, client A, tenant 1
let b1: Conn; // org 1, client B, tenant 1 (GR-04)
let b2: Conn; // org 1, client B, tenant 2
let c1: Conn; // org 2, client C, tenant 1
let d3: Conn; // org 2, client D, tenant 3
let azureA: string;

async function client(orgId: string, name: string) {
  const { data, error } = await db
    .from("clients")
    .insert({ organization_id: orgId, name })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

async function connect(
  orgId: string,
  clientId: string,
  tenant: string,
  app = APP,
  secretValue = `mock-secret-${tenant}`,
): Promise<Conn> {
  const { data, error } = await db
    .from("cloud_connections")
    .insert({
      organization_id: orgId,
      client_id: clientId,
      provider: "microsoft_graph",
      display_name: `Graph ${tenant.slice(-1)}`,
      auth_method: "service_principal",
      external_tenant_id: tenant,
      application_id: app,
      status: "pending",
    })
    .select("id")
    .single();
  if (error) throw error;
  const sealed = sealCredential(data.id, { type: "client_secret", clientSecret: secretValue });
  await sql`insert into private.cloud_credentials
              (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
            values (${data.id}, ${orgId}, ${sealed.keyVersion}, ${sealed.iv}, ${sealed.authTag},
                    ${sealed.ciphertext})`;
  return { orgId, clientId, id: data.id, tenant };
}

const readerFactory = createGraphReaderFactory({
  tokenProvider: graph.tokenProvider,
  transport: {
    fetch: (input, init) => graph.fetch(input, init),
    maxRetries: 1,
    sleep: async (ms) => void waits.push(ms),
  },
});

async function queue(c: Conn, over: Record<string, unknown> = {}) {
  const { data, error } = await db
    .from("sync_jobs")
    .insert({
      organization_id: c.orgId,
      client_id: c.clientId,
      connection_id: c.id,
      kind: "identity",
      trigger: "manual",
      status: "queued",
      priority: 0,
      run_after: "2000-01-01T00:00:00Z",
      ...over,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

async function work(jobId: string, factory = readerFactory) {
  const res = await processNextJob({
    db,
    leaseClient,
    workerId: "graph-test",
    readerFactory: async () => {
      throw new Error("a Graph job must never build an Azure reader");
    },
    graphReaderFactory: factory,
    heartbeatMs: 60_000,
    log: (m) => logs.push(m),
  });
  expect(res?.jobId).toBe(jobId);
  return res!;
}

/** Retries a test left behind must not be claimed by the next one. */
const cancelQueued = (c: Conn) =>
  db
    .from("sync_jobs")
    .update({ status: "cancelled" })
    .eq("connection_id", c.id)
    .eq("status", "queued");

async function read(c: Conn) {
  return work(await queue(c));
}

async function row(c: Conn) {
  const { data } = await db.from("cloud_connections").select("*").eq("id", c.id).single();
  return data!;
}
/** The states of everything but group members, which have a documented limit and no message. */
const unlimited = async (c: Conn) => {
  const { directory_group_members: members, ...rest } = await caps(c);
  expect(members).toMatchObject({
    status: "partial",
    limitedAt: members!.checkedAt,
  });
  expect(members!.message).toBeUndefined();
  return Object.values(rest).map((x) => x.status);
};
const caps = async (c: Conn) =>
  (await row(c)).capabilities as Record<
    string,
    {
      status?: string;
      message?: string;
      checkedAt?: string;
      lastCompleteAt?: string;
      limitedAt?: string;
      waitUntil?: string;
    }
  >;

/** As if the time Microsoft asked for had passed. */
async function endWaits(c: Conn) {
  await sql`delete from private.provider_quota_waits`;
  await sql`update public.cloud_connections
               set capabilities = (select jsonb_object_agg(k, v - 'waitUntil' - 'throttled')
                                     from jsonb_each(capabilities) e(k, v))
             where id = ${c.id}`;
}

async function names(c: Conn, type: string, returned = true) {
  const rows = await sql<{ display_name: string }[]>`
    select display_name from public.directory_objects
     where connection_id = ${c.id} and object_type = ${type}
       and (not_returned_since is null) = ${returned} order by display_name`;
  return rows.map((r) => r.display_name);
}

beforeAll(async () => {
  // Disposable stack only: jobs other suites left queued would be claimed first.
  await sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`;
  [owner1, owner2, viewer, restricted] = await Promise.all([
    createTestUser("graph-owner1"),
    createTestUser("graph-owner2"),
    createTestUser("graph-viewer"),
    createTestUser("graph-restricted"),
  ]);
  org1 = await createOrg(owner1, "Graph sync one");
  org2 = await createOrg(owner2, "Graph sync two");
  const [ca, cb, cc, cd] = [
    await client(org1, "Client A"),
    await client(org1, "Client B"),
    await client(org2, "Client C"),
    await client(org2, "Client D"),
  ];
  await addMember(org1, viewer, "viewer");
  await addMember(org1, restricted, "security_analyst", "restricted", [ca]);
  a1 = await connect(org1, ca, T1);
  b1 = await connect(org1, cb, T1);
  b2 = await connect(org1, cb, T2);
  c1 = await connect(org2, cc, T1);
  d3 = await connect(org2, cd, T3, APP2);
  const azure = await db
    .from("cloud_connections")
    .insert({
      organization_id: org1,
      client_id: ca,
      provider: "azure",
      display_name: "Azure A",
      auth_method: "service_principal",
      new_subscriptions: "include",
      external_tenant_id: T1,
      application_id: randomUUID(),
      status: "active",
    })
    .select("id")
    .single();
  if (azure.error) throw azure.error;
  azureA = azure.data.id;

  const apps = (tenant: string, app = APP) => ({
    [app]: { secret: `mock-secret-${tenant}`, permissions: [...REQUIRED] },
  });
  graph.tenant(T1, {
    apps: apps(T1),
    users: [
      user(SHARED_ID, "Mila Adams", "one.example"),
      user(id(2), "Omar Brown", "one.example"),
      user(id(3), "Lea Clark", "one.example"),
    ],
    groups: [group(id(10), "Operators"), group(id(11), "Auditors"), group(id(12), "Release")],
    applications: [
      application(id(20), id(120), "One billing", {
        passwordCredentials: [secret(id(220), inDays(12)), secret(id(221), inDays(400))],
      }),
      application(id(21), id(121), "One portal", {
        keyCredentials: [certificate(id(222), inDays(-4))],
      }),
      application(id(22), id(122), "One empty"),
    ],
    servicePrincipals: [
      servicePrincipal(id(30), id(120), "One billing"),
      servicePrincipal(id(31), id(131), "one-vm", {
        servicePrincipalType: "ManagedIdentity",
        keyCredentials: [certificate(id(231), inDays(3))],
      }),
      servicePrincipal(id(32), id(132), "One gadget", { servicePrincipalType: "FutureType" }),
    ],
  });
  graph.tenant(T2, {
    apps: apps(T2),
    users: [user(SHARED_ID, "Tenant Two Person", "two.example")],
    groups: [],
    applications: [],
    servicePrincipals: [servicePrincipal(id(40), id(140), "Two service")],
  });
  graph.tenant(T3, {
    apps: apps(T3, APP2),
    users: [user(id(4), "Three Person", "three.example")],
    groups: [group(id(13), "Three group")],
    applications: [],
    servicePrincipals: [],
  });
}, 60_000);

afterAll(async () => {
  await db
    .from("sync_jobs")
    .update({ status: "cancelled" })
    .in("organization_id", [org1, org2])
    .eq("status", "queued");
  await sql.end();
});

describe("complete reads of several tenants", () => {
  it("each connection reads its own tenant completely and is active", async () => {
    for (const c of [a1, b1, b2, c1, d3]) {
      const from = graph.calls.length;
      const res = await read(c);
      expect(res.outcome.status).toBe("succeeded");
      expect(res.recorded).toBe(true);
      const calls = graph.calls.slice(from);
      expect([...new Set(calls.map((x) => x.tenant))]).toEqual([c.tenant]);
      expect([...new Set(calls.map((x) => x.method))]).toEqual(["GET"]);
      expect((await row(c)).status).toBe("active");
    }
    expect(await names(a1, "user")).toEqual(["Lea Clark", "Mila Adams", "Omar Brown"]);
    expect(await names(b1, "user")).toEqual(["Lea Clark", "Mila Adams", "Omar Brown"]);
    expect(await names(b2, "user")).toEqual(["Tenant Two Person"]);
    expect(await names(d3, "group")).toEqual(["Three group"]);
    // Pages of two rows were followed to the end.
    expect(graph.calls.some((x) => x.source === "users" && x.page === 1)).toBe(true);
  });

  it("an empty list is stored as a complete read, with its date", async () => {
    expect(await names(b2, "group")).toEqual([]);
    const c = await caps(b2);
    expect(c.directory_groups).toMatchObject({ status: "available" });
    expect(c.directory_groups!.lastCompleteAt).toBeTruthy();
  });

  it("records the permission check of the application", async () => {
    expect((await row(a1)).permission_check).toMatchObject({
      result: "read_only",
      write: [],
      extraRead: [],
      missing: [],
    });
  });

  it("stores only announced properties; no secret material, and nothing private in logs", async () => {
    const dump = JSON.stringify([
      await sql`select to_jsonb(o) from public.directory_objects o where organization_id in (${org1}, ${org2})`,
      await sql`select to_jsonb(k) from public.directory_credentials k where organization_id in (${org1}, ${org2})`,
    ]);
    for (const forbidden of [
      "+000000000",
      '"hint"',
      "hint-marker",
      "secretText",
      "customKeyIdentifier",
      "THUMB-marker",
    ])
      expect(dump).not.toContain(forbidden);
    const said = JSON.stringify([
      logs,
      await sql`select message from public.sync_job_events where organization_id in (${org1}, ${org2})`,
      await sql`select to_jsonb(j) from public.sync_jobs j where organization_id in (${org1}, ${org2})`,
      await sql`select to_jsonb(l) from public.audit_logs l where organization_id in (${org1}, ${org2})`,
    ]);
    for (const forbidden of [
      "Mila",
      "Omar",
      "one.example",
      "One billing",
      "Operators",
      "mock-secret",
      "mock.",
    ])
      expect(said).not.toContain(forbidden);
  });

  it("an unknown type is stored as Microsoft names it; a managed identity never expires", async () => {
    const [gadget] = await sql<{ sub_type: string }[]>`
      select sub_type from public.directory_objects
       where connection_id = ${a1.id} and display_name = 'One gadget'`;
    expect(gadget!.sub_type).toBe("FutureType");
    const [managed] = await sql<{ renewed_by_microsoft: boolean }[]>`
      select k.renewed_by_microsoft from public.directory_credentials k
        join public.directory_objects o using (connection_id, object_type, object_id)
       where k.connection_id = ${a1.id} and o.display_name = 'one-vm'`;
    expect(managed!.renewed_by_microsoft).toBe(true);
  });

  it("announces the first read once per connection, to members with Identity only", async () => {
    const notes = await sql<{ user_id: string; title: string; client_id: string }[]>`
      select user_id, title, client_id from public.notifications
       where organization_id = ${org1} and category = 'app_credential_expiry'`;
    // Client A and client B each: billing (12 days) and portal (expired 4 days ago).
    const mine = notes.filter((n) => n.user_id === owner1.id);
    expect(mine.map((n) => n.title)).toEqual([
      "2 applications have credentials that expired or expire soon",
      "2 applications have credentials that expired or expire soon",
    ]);
    expect(notes.filter((n) => n.user_id === viewer.id)).toEqual([]);
    expect(notes.filter((n) => n.user_id === restricted.id).map((n) => n.client_id)).toEqual([
      a1.clientId,
    ]);
  });
});

describe("what each member sees", () => {
  const repo = (u: TestUser, org: string) => new LiveRepository(u.client, org, u.id);

  it("counts, lists and credentials follow role and client", async () => {
    const owner = await repo(owner1, org1).directoryCounts();
    expect([...owner.keys()].sort()).toEqual([a1.id, b1.id, b2.id].sort());
    expect(owner.get(a1.id)).toEqual({
      user: 3,
      group: 3,
      application: 3,
      service_principal: 3,
    });
    expect([...(await repo(restricted, org1).directoryCounts()).keys()]).toEqual([a1.id]);
    expect((await repo(viewer, org1).directoryCounts()).size).toBe(0);
    // The viewer still sees that the connection exists and its state.
    expect((await repo(viewer, org1).listGraphConnections()).length).toBe(3);
    expect(
      await repo(viewer, org1).searchDirectory({ connectionId: a1.id, type: "user" }),
    ).toBeNull();
    // A manipulated id: another client's and another organization's connection.
    expect(
      await repo(restricted, org1).searchDirectory({ connectionId: b1.id, type: "user" }),
    ).toBeNull();
    expect(
      await repo(owner2, org2).searchDirectory({ connectionId: a1.id, type: "user" }),
    ).toBeNull();
    expect(
      (await repo(owner2, org2).listCredentialAlerts()).every((x) => x.connectionId === c1.id),
    ).toBe(true);
    // Azure screens never receive a Graph connection.
    expect((await repo(owner1, org1).listConnections()).map((x) => x.id)).toEqual([azureA]);
  });

  it("finds people and applications by every sign of their names (C-01)", async () => {
    const t = graph.tenants.get(T2)!;
    const [users, principals] = [t.users, t.servicePrincipals];
    const guest = "ana.petrova_partner.example#EXT#@two.example";
    const odd = 'Pay (EU), 100% & R&D *test* #1 "main" o\'b+c\\d';
    t.users = [
      ...users,
      { ...user(id(50), "Ana Petrova", "two.example"), userPrincipalName: guest },
      {
        ...user(id(51), "Ana Other", "two.example"),
        userPrincipalName: "ana.petrovaXpartner@two.example",
      },
    ];
    t.servicePrincipals = [
      ...principals,
      servicePrincipal(id(52), id(152), odd, { appOwnerOrganizationId: T2 }),
      servicePrincipal(id(53), id(153), "Pay EU 100 test 1 main", { appOwnerOrganizationId: T2 }),
    ];
    try {
      await read(b2);
      const find = async (
        type: "user" | "service_principal",
        search: string,
        filter?: "registered_here",
      ) =>
        (await repo(owner1, org1).searchDirectory({
          connectionId: b2.id,
          type,
          search,
          filter,
        }))!.rows.map((r) => r.userPrincipalName ?? r.displayName);
      for (const text of [guest, guest.toUpperCase(), "#EXT#", "petrova_partner", ` ${guest} `])
        expect(await find("user", text), text).toEqual([guest]);
      // A shortened text finds what begins with it; a text that is nobody's name finds nobody.
      expect(await find("user", "#EXT#@one.example")).toEqual([]);
      for (const text of [odd, "(EU), 100%", "R&D *test*", "#1", '"main"', "o'b+c", "c\\d"])
        for (const filter of [undefined, "registered_here"] as const)
          expect(await find("service_principal", text, filter), `${text} ${filter}`).toEqual([odd]);
      expect(await find("service_principal", "x".repeat(600), "registered_here")).toEqual([]);
      // Text that looks like a filter is a text.
      expect(await find("service_principal", "x),tenant_id.neq.(y", "registered_here")).toEqual([]);
    } finally {
      t.users = users;
      t.servicePrincipals = principals;
      await read(b2);
      await sql`delete from public.directory_objects where connection_id = ${b2.id} and not_returned_since is not null`;
    }
  });

  it("an Azure principal gets the name of its own tenant, never of another with the same id", async () => {
    const r = repo(owner1, org1);
    const graphB = await r.listGraphConnections(b1.clientId);
    const found = await r.directoryNames(b1.clientId, [SHARED_ID]);
    expect(found).toHaveLength(2);
    const look = (tenant: string) =>
      principalName(
        { id: SHARED_ID.toUpperCase(), type: "User" },
        { externalTenantId: tenant },
        graphB,
        found,
        new Date(),
        48,
      );
    expect(look(T1)).toMatchObject({ kind: "name", name: "Mila Adams", note: null });
    expect(look(T2)).toMatchObject({ kind: "name", name: "Tenant Two Person", note: null });
    expect(look(T3)).toMatchObject({
      kind: "id",
      reason: "Microsoft Graph is not connected for this tenant",
    });
  });
});

describe("partial, failed and limited reads keep what is known", () => {
  it("a refused list keeps its data and date; the others are read", async () => {
    const before = await caps(a1);
    graph.tenants.get(T1)!.apps[APP]!.permissions = ["User.ReadBasic.All", "Application.Read.All"];
    graph.tenants.get(T1)!.users.push(user(id(5), "Nina Davis", "one.example"));
    const res = await read(a1);
    graph.tenants.get(T1)!.apps[APP]!.permissions = [...REQUIRED];
    expect(res.outcome.status).toBe("partial");
    // A refusal is not temporary: nothing is retried by itself.
    expect(res.outcome.followUp).toBeUndefined();
    const after = await caps(a1);
    expect(after.directory_groups!.status).toBe("missing_permission");
    expect(after.directory_groups!.message).toContain("Group.ReadBasic.All");
    expect(after.directory_groups!.lastCompleteAt).toBe(before.directory_groups!.lastCompleteAt);
    expect(await names(a1, "group")).toEqual(["Auditors", "Operators", "Release"]);
    expect(await names(a1, "user")).toContain("Nina Davis");
    const c = await row(a1);
    expect(c.status).toBe("degraded");
    expect(c.permission_check).toMatchObject({ missing: ["Group.ReadBasic.All"] });
    const [graphA] = (
      await new LiveRepository(owner1.client, org1, owner1.id).listGraphConnections(a1.clientId)
    ).slice(0, 1);
    const shown = directoryRead(graphA!, "group", new Date(), 48);
    expect(shown).toMatchObject({ state: "outdated", denied: true, hasCompleteRead: true });
  });

  it("a failure on a later page stores nothing of that list and retries only it", async () => {
    const before = await caps(a1);
    graph.tenants.get(T1)!.users.push(user(id(6), "Paul Evans", "one.example"));
    graph.fault(T1, "users", { status: 503, code: "serviceNotAvailable", fromPage: 1 });
    const res = await read(a1);
    graph.fault(T1, "users", null);
    expect(res.outcome.status).toBe("partial");
    expect(await names(a1, "user")).not.toContain("Paul Evans");
    expect((await caps(a1)).directory_users!.lastCompleteAt).toBe(
      before.directory_users!.lastCompleteAt,
    );
    const { data: retry } = await db
      .from("sync_jobs")
      .select("id, kind, trigger, retry_capabilities")
      .eq("follow_up_of", res.jobId)
      .single();
    expect(retry).toMatchObject({
      kind: "identity",
      trigger: "retry",
      retry_capabilities: ["directory_users"],
    });
    await db
      .from("sync_jobs")
      .update({ run_after: "2000-01-01T00:00:00Z", priority: 0 })
      .eq("id", retry!.id);
    const from = graph.calls.length;
    const second = await work(retry!.id);
    expect(second.outcome.status).toBe("succeeded");
    expect([...new Set(graph.calls.slice(from).map((x) => x.source))].sort()).toEqual([
      "permissions",
      "users",
    ]);
    expect(await names(a1, "user")).toContain("Paul Evans");
    expect((await row(a1)).status).toBe("active");
  });

  it("all four lists failing for a while: kept data, and the follow-up reads them", async () => {
    const before = await caps(b2);
    const sources = ["users", "groups", "applications", "servicePrincipals"] as const;
    for (const s of sources) graph.fault(T2, s, { status: 503, code: "serviceNotAvailable" });
    const res = await read(b2);
    for (const s of sources) graph.fault(T2, s, null);
    expect(res.outcome.status).toBe("failed");
    const c = await row(b2);
    // "error" would exclude the connection from the follow-up and from the schedule.
    expect(c.status).toBe("degraded");
    expect((await caps(b2)).directory_users).toMatchObject({
      status: "error",
      lastCompleteAt: before.directory_users!.lastCompleteAt,
    });
    const { data: retry } = await db
      .from("sync_jobs")
      .select("id, retry_capabilities")
      .eq("follow_up_of", res.jobId)
      .single();
    // What belongs to the lists follows them.
    expect([...retry!.retry_capabilities!].sort()).toEqual([...IDENTITY_CAPABILITIES].sort());
    await db
      .from("sync_jobs")
      .update({ run_after: "2000-01-01T00:00:00Z", priority: 0 })
      .eq("id", retry!.id);
    expect((await work(retry!.id)).outcome.status).toBe("succeeded");
    expect((await row(b2)).status).toBe("active");
  });

  it("an object left out by two complete reads is marked, and unmarked when it comes back", async () => {
    const t = graph.tenants.get(T1)!;
    const kept = t.users;
    t.users = kept.filter((u) => u.displayName !== "Omar Brown");
    await read(a1);
    // Reading to the last page is no snapshot: an object can move between two pages (L-02).
    expect(await names(a1, "user", false)).toEqual([]);
    await read(a1);
    expect(await names(a1, "user", false)).toEqual(["Omar Brown"]);
    t.users = kept;
    await read(a1);
    expect(await names(a1, "user", false)).toEqual([]);
  });

  it("a long wait applies to the tenant and application, not to another tenant", async () => {
    graph.fault(T1, "groups", { status: 429, code: "TooManyRequests", retryAfterSeconds: 900 });
    const res = await read(a1);
    expect(res.outcome.status).toBe("partial");
    // The same tenant and application through another client's connection: nothing is asked.
    let from = graph.calls.length;
    const same = await read(b1);
    expect(graph.calls.length).toBe(from);
    expect(Object.values(same.outcome.capabilityResults).map((r) => r?.status)).toEqual(
      Array(9).fill("skipped"),
    );
    expect(await names(b1, "user")).toHaveLength(3);
    // Another tenant reads normally.
    from = graph.calls.length;
    expect((await read(b2)).outcome.status).toBe("succeeded");
    expect(graph.calls.length).toBeGreaterThan(from);
    graph.fault(T1, "groups", null);
    await endWaits(a1);
    await cancelQueued(a1);
    await cancelQueued(b1);
  });

  it("postponed by a wait another connection got: the lists do not pass as just read", async () => {
    const before = await caps(b1);
    await sql`insert into private.provider_quota_waits (identity_key, scope, connection_id, wait_until)
              select private.job_quota_identity(j, 'microsoft_graph'), 'microsoft_graph', ${a1.id},
                     now() + interval '20 minutes'
                from public.sync_jobs j where j.connection_id = ${a1.id} limit 1`;
    const from = graph.calls.length;
    const res = await read(b1);
    await sql`delete from private.provider_quota_waits`;
    await cancelQueued(b1);
    expect(graph.calls).toHaveLength(from);
    expect(res.outcome.status).toBe("partial");
    const c = (
      await new LiveRepository(owner1.client, org1, owner1.id).listGraphConnections(b1.clientId)
    ).find((x) => x.id === b1.id)!;
    expect(directoryRead(c, "user", new Date(), 48)).toMatchObject({
      state: "outdated",
      reason: "Microsoft Graph limited the requests.",
      lastCompleteAt: before.directory_users!.lastCompleteAt,
    });
    await endWaits(b1);
    expect((await read(b1)).outcome.status).toBe("succeeded");
    expect((await row(b1)).status).toBe("active");
  });

  it("short throttling waits at least as long as Microsoft asks and then completes", async () => {
    waits.length = 0;
    graph.fault(T2, "servicePrincipals", {
      status: 429,
      code: "TooManyRequests",
      retryAfterSeconds: 7,
      times: 1,
    });
    expect((await read(b2)).outcome.status).toBe("succeeded");
    expect(waits.some((w) => w >= 7000)).toBe(true);
  });
});

/** Owner request 2026-12-25: an organization's directory and a customer directory of one client. */
describe("two directories of one client", () => {
  const repo = (u: TestUser, org: string) => new LiveRepository(u.client, org, u.id);

  it("the same person in both stays two accounts, never merged by address", async () => {
    // The very same sign-in name and address in tenant 1 and tenant 2.
    const same = { mail: "mila.adams@one.example", userPrincipalName: "mila.adams@one.example" };
    graph.tenants.get(T2)!.users.push({ ...user(id(50), "Mila Adams", "one.example"), ...same });
    await read(b1);
    await read(b2);
    const rows = await sql<{ connection_id: string; tenant_id: string; object_id: string }[]>`
      select connection_id, tenant_id, object_id from public.directory_objects
       where client_id = ${b1.clientId} and object_type = 'user' and display_name = 'Mila Adams'
       order by tenant_id`;
    expect(rows).toEqual([
      { connection_id: b1.id, tenant_id: T1, object_id: SHARED_ID },
      { connection_id: b2.id, tenant_id: T2, object_id: id(50) },
    ]);
    // Each list holds its own directory only, whatever is searched for.
    const owner = repo(owner1, org1);
    for (const [c, object] of [
      [b1, SHARED_ID],
      [b2, id(50)],
    ] as const) {
      const page = await owner.searchDirectory({
        connectionId: c.id,
        type: "user",
        search: "mila",
      });
      expect(page!.rows.map((r) => [r.connectionId, r.objectId])).toEqual([[c.id, object]]);
    }
  });

  it("one with a wrong secret fails alone: the other is read, with its own state and dates", async () => {
    const before = { b1: await row(b1), b2: await row(b2) };
    const kept = await names(b2, "user");
    graph.tenants.get(T2)!.apps[APP]!.secret = "changed-in-entra";
    // Both wait at the same time; neither job waits for the other's result.
    const [bad, good] = [await queue(b2), await queue(b1)];
    const outcomes = new Map<string, string>();
    for (let i = 0; i < 2; i++) {
      const res = await processNextJob({
        db,
        leaseClient,
        workerId: "graph-test",
        readerFactory: async () => {
          throw new Error("a Graph job must never build an Azure reader");
        },
        graphReaderFactory: readerFactory,
        heartbeatMs: 60_000,
        log: (m) => logs.push(m),
      });
      outcomes.set(res!.jobId, res!.outcome.status);
    }
    graph.tenants.get(T2)!.apps[APP]!.secret = `mock-secret-${T2}`;
    expect(outcomes.get(bad)).toBe("failed");
    expect(outcomes.get(good)).toBe("succeeded");
    const after = { b1: await row(b1), b2: await row(b2) };
    expect(after.b1.status).toBe("active");
    expect(Date.parse(after.b1.last_successful_sync_at!)).toBeGreaterThan(
      Date.parse(before.b1.last_successful_sync_at!),
    );
    expect(after.b2.status).toBe("error");
    expect(after.b2.last_successful_sync_at).toBe(before.b2.last_successful_sync_at);
    expect(await names(b2, "user")).toEqual(kept);
    // The good secret again: read by its own job, without touching the first directory.
    await cancelQueued(b2);
    expect((await read(b2)).outcome.status).toBe("succeeded");
    expect((await row(b2)).status).toBe("active");
    expect((await row(b1)).updated_at).toBe(after.b1.updated_at);
  });

  it("two directories are synchronized on request, each with its own job", async () => {
    for (const c of [b1, b2]) await cancelQueued(c);
    const asked = await Promise.all(
      [b1, b2].map((c) =>
        owner1.client.rpc("request_sync", { p_connection_id: c.id, p_kind: "full" }),
      ),
    );
    expect(asked.map((a) => a.error)).toEqual([null, null]);
    const { data } = await db
      .from("sync_jobs")
      .select("connection_id, kind")
      .in("connection_id", [b1.id, b2.id])
      .eq("status", "queued");
    expect(data!.map((j) => j.connection_id).sort()).toEqual([b1.id, b2.id].sort());
    expect(new Set(data!.map((j) => j.kind))).toEqual(new Set(["identity"]));
    for (const c of [b1, b2]) await cancelQueued(c);
    // Neither a viewer nor another organization's owner can ask.
    for (const u of [viewer, owner2]) {
      const refused = await u.client.rpc("request_sync", {
        p_connection_id: b2.id,
        p_kind: "full",
      });
      expect(refused.error).not.toBeNull();
    }
  });

  it("the filter for applications registered in the directory uses that directory's tenant", async () => {
    const principals = graph.tenants.get(T2)!.servicePrincipals;
    principals.push(
      servicePrincipal(id(41), id(141), "Two own app", { appOwnerOrganizationId: T2 }),
      servicePrincipal(id(42), id(142), "Of tenant one", { appOwnerOrganizationId: T1 }),
    );
    await read(b2);
    const q = {
      connectionId: b2.id,
      type: "service_principal",
      filter: "registered_here",
    } as const;
    const page = await repo(owner1, org1).searchDirectory(q);
    expect(page!.rows.map((r) => r.displayName)).toEqual(["Two own app"]);
    expect(page!.total).toBe(1);
    expect(
      (await repo(owner1, org1).searchDirectory({ ...q, search: "nothing like it" }))!.rows,
    ).toEqual([]);
    // "_" is searched for as it is written, as everywhere else in this list.
    const found = async (search: string) =>
      (await repo(owner1, org1).searchDirectory({ ...q, search }))!.rows.map((r) => r.displayName);
    expect(await found("own app")).toEqual(["Two own app"]);
    expect(await found("own_app")).toEqual([]);
    for (const [u, org] of [
      [viewer, org1],
      [restricted, org1],
      [owner2, org2],
    ] as const)
      expect((await repo(u, org).searchDirectory(q))?.rows ?? []).toEqual([]);
  });

  it("a directory Azure names is found only by those who may see that client", async () => {
    const FOUND_A = "c1000000-0000-4000-8000-0000000000f1";
    const FOUND_B = "c1000000-0000-4000-8000-0000000000f2";
    const subscriptions: string[] = [];
    const link = async (clientId: string, connectionId: string, tenant: string, name: string) => {
      const sub = await db
        .from("cloud_subscriptions")
        .insert({
          organization_id: org1,
          client_id: clientId,
          connection_id: connectionId,
          provider: "azure",
          external_id: randomUUID(),
          display_name: name,
        })
        .select("id")
        .single();
      if (sub.error) throw sub.error;
      subscriptions.push(sub.data.id);
      const { error } = await db.from("resources").insert({
        organization_id: org1,
        client_id: clientId,
        connection_id: connectionId,
        subscription_id: sub.data.id,
        provider: "azure",
        external_id: `/subscriptions/x/resourceGroups/rg/providers/Microsoft.AzureActiveDirectory/ciamDirectories/${name}`,
        name,
        provider_type: "microsoft.azureactivedirectory/ciamdirectories",
        category: "identity",
        region: "europe",
        resource_group: "rg",
        properties: { tenantId: tenant },
      });
      if (error) throw error;
    };
    const azureB = await db
      .from("cloud_connections")
      .insert({
        organization_id: org1,
        client_id: b1.clientId,
        provider: "azure",
        display_name: "Azure B",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: T1,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (azureB.error) throw azureB.error;
    await link(a1.clientId, azureA, FOUND_A, "shop-a.example");
    await link(b1.clientId, azureB.data.id, FOUND_B, "shop-b.example");
    // Tenant 2 is linked as well, but the client reads it already.
    await link(b1.clientId, azureB.data.id, T2.toUpperCase(), "connected.example");
    const found = async (u: TestUser, org: string, clientId: string | null = null) => {
      const r = repo(u, org);
      const [page, azure, connected] = await Promise.all([
        r.listResources({
          clientId,
          providerTypes: DIRECTORY_RESOURCE_TYPES,
          withProperties: true,
          pageSize: 500,
        }),
        r.listConnections(clientId),
        r.listGraphConnections(clientId),
      ]);
      return unconnectedDirectories(linkedDirectories(page.rows), azure, connected).map(
        (d) => d.tenantId,
      );
    };
    expect((await found(owner1, org1)).sort()).toEqual([FOUND_A, FOUND_B]);
    expect(await found(owner1, org1, b1.clientId)).toEqual([FOUND_B]);
    expect(await found(restricted, org1)).toEqual([FOUND_A]);
    // A manipulated client id in the address gives nothing.
    expect(await found(restricted, org1, b1.clientId)).toEqual([]);
    expect(await found(owner2, org2)).toEqual([]);
    expect(await found(owner2, org1)).toEqual([]);
    // The next tests read this Azure connection with subscriptions of their own.
    for (const [table, column] of [
      ["resources", "subscription_id"],
      ["cloud_subscriptions", "id"],
    ] as const) {
      const { error } = await db
        .from(table)
        .delete()
        .in(column as "id", subscriptions);
      expect(error).toBeNull();
    }
    const removed = await db.from("cloud_connections").delete().eq("id", azureB.data.id);
    expect(removed.error).toBeNull();
  });
});

describe("the application's own permissions and sign-in", () => {
  it("a write permission stops the job before any list; data and dates stay (GR-10)", async () => {
    const before = await caps(d3);
    const app = graph.tenants.get(T3)!.apps[APP2]!;
    app.permissions.push("User.ReadWrite.All");
    const from = graph.calls.length;
    const res = await read(d3);
    app.permissions.pop();
    expect(res.outcome).toMatchObject({ status: "failed", permanent: true });
    expect([...new Set(graph.calls.slice(from).map((x) => x.source))]).toEqual(["permissions"]);
    const c = await row(d3);
    expect(c.status).toBe("error");
    expect(c.status_message).toContain("User.ReadWrite.All");
    expect(c.permission_check).toMatchObject({ result: "write", write: ["User.ReadWrite.All"] });
    expect((await caps(d3)).directory_users).toMatchObject({
      status: "error",
      lastCompleteAt: before.directory_users!.lastCompleteAt,
    });
    expect(await names(d3, "user")).toEqual(["Three Person"]);
    // Corrected in Microsoft Entra: the next synchronization reads again.
    expect((await read(d3)).outcome.status).toBe("succeeded");
    expect((await row(d3)).status).toBe("active");
  });

  it.each([
    ["a temporary error", { status: 503, code: "ServiceNotAvailable" }, false],
    ["a refused check", { status: 403, code: "Authorization_RequestDenied" }, true],
  ])(
    "a write permission found earlier still refuses after %s of the check",
    async (_name, fault, permanent) => {
      const app = graph.tenants.get(T3)!.apps[APP2]!;
      app.permissions.push("User.ReadWrite.All");
      await read(d3);
      const from = graph.calls.length;
      graph.fault(T3, "permissions", fault);
      const jobId = await queue(d3);
      const res = await work(jobId);
      graph.fault(T3, "permissions", null);
      app.permissions.pop();
      await cancelQueued(d3);
      expect(res.outcome.status).toBe("failed");
      expect(res.outcome.permanent ?? false).toBe(permanent);
      expect([...new Set(graph.calls.slice(from).map((x) => x.source))]).toEqual(["permissions"]);
      const c = await row(d3);
      expect(c.status).toBe("error");
      expect(c.status_message).toContain("The check could not be repeated");
      expect(c.permission_check).toMatchObject({ result: "write" });
      // A check that shows it is gone ends the refusal.
      expect((await read(d3)).outcome.status).toBe("succeeded");
    },
  );

  it("without Application.Read.All the check is 'not checked', never read-only", async () => {
    const app = graph.tenants.get(T3)!.apps[APP2]!;
    app.permissions = ["User.ReadBasic.All", "Group.ReadBasic.All"];
    const res = await read(d3);
    app.permissions = [...REQUIRED];
    expect(res.outcome.status).toBe("partial");
    expect((await row(d3)).permission_check).toMatchObject({ result: "not_checked" });
    expect((await caps(d3)).directory_applications!.status).toBe("missing_permission");
    await read(d3);
  });

  it.each([
    ["secret_expired", "expired"],
    ["removed", "Access removed"],
    ["disabled", "Access removed"],
  ] as const)(
    "sign-in refused (%s): the connection says so and others go on",
    async (kind, text) => {
      const app = graph.tenants.get(T3)!.apps[APP2]!;
      app.signIn = kind;
      const res = await read(d3);
      delete app.signIn;
      expect(res.outcome).toMatchObject({ status: "failed", permanent: true });
      const c = await row(d3);
      expect(c.status).toBe("error");
      expect(c.status_message).toContain(text);
      expect(await names(d3, "user")).toEqual(["Three Person"]);
      expect((await read(c1)).outcome.status).toBe("succeeded");
      expect((await read(d3)).outcome.status).toBe("succeeded");
    },
  );
});

describe("sign-in and the check, continued", () => {
  it("Microsoft Entra unreachable: lists are not called current, and the schedule goes on", async () => {
    const before = await caps(d3);
    const app = graph.tenants.get(T3)!.apps[APP2]!;
    app.signIn = "unreachable";
    const res = await read(d3);
    delete app.signIn;
    await cancelQueued(d3);
    expect(res.outcome.status).toBe("failed");
    expect(res.outcome.permanent ?? false).toBe(false);
    expect((await row(d3)).status).toBe("degraded");
    const c = (
      await new LiveRepository(owner2.client, org2, owner2.id).listGraphConnections(d3.clientId)
    )[0]!;
    expect(directoryRead(c, "user", new Date(), 48)).toMatchObject({
      state: "outdated",
      lastCompleteAt: before.directory_users!.lastCompleteAt,
    });
    await sql`update public.cloud_connections set last_sync_at = now() - interval '9 days'
               where id = ${d3.id}`;
    await sql`select public.enqueue_scheduled_syncs()`;
    const { data } = await db
      .from("sync_jobs")
      .select("trigger")
      .eq("connection_id", d3.id)
      .eq("status", "queued");
    expect(data).toEqual([{ trigger: "scheduled" }]);
    await sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`;
    expect((await read(d3)).outcome.status).toBe("succeeded");
    expect((await row(d3)).status).toBe("active");
  });

  it("the name of another API reaches neither the job events nor the audit log", async () => {
    const app = graph.tenants.get(T3)!.apps[APP2]!;
    app.extraAssignments = [
      {
        appRoleId: id(900),
        resourceId: id(901),
        resourceDisplayName: "Private payroll",
      },
    ];
    const from = logs.length;
    const res = await read(d3);
    delete app.extraAssignments;
    expect(res.outcome.status).toBe("succeeded");
    expect((await row(d3)).permission_check).toMatchObject({
      result: "unclear",
      unclear: ["A permission of another API"],
    });
    const [kept] = await sql<{ events: number; audits: number }[]>`
      select (select count(*)::int from public.sync_job_events where message ilike '%payroll%') events,
             (select count(*)::int from public.audit_logs where metadata::text ilike '%payroll%') audits`;
    expect(kept).toEqual({ events: 0, audits: 0 });
    expect(logs.slice(from).join(" ")).not.toContain("payroll");
    await read(d3);
  });
});

describe("Azure and Graph are independent", () => {
  it("each provider's failure leaves the other's jobs, waits and state alone", async () => {
    const subscription = randomUUID();
    setSubscription(subscription);
    const known = await db.from("cloud_subscriptions").insert({
      organization_id: org1,
      client_id: a1.clientId,
      connection_id: azureA,
      provider: "azure",
      external_id: subscription,
      display_name: "Azure A production",
    });
    expect(known.error).toBeNull();
    const azureJob = async () =>
      (
        await db
          .from("sync_jobs")
          .insert({
            organization_id: org1,
            client_id: a1.clientId,
            connection_id: azureA,
            kind: "full",
            trigger: "manual",
            status: "queued",
            priority: 0,
            run_after: "2000-01-01T00:00:00Z",
          })
          .select("id")
          .single()
      ).data!.id;
    const runAzure = async (reader: ScriptedReader) => {
      const jobId = await azureJob();
      const res = await processNextJob({
        db,
        leaseClient,
        workerId: "graph-test",
        readerFactory: async () => reader,
        graphReaderFactory: async () => {
          throw new Error("an Azure job must never build a Graph reader");
        },
        heartbeatMs: 60_000,
      });
      expect(res?.jobId).toBe(jobId);
      return res!;
    };
    // Azure is limited: Graph reads, and holds no Azure wait.
    const limited = new ScriptedReader();
    limited.tenantId = T1;
    limited.graph = [vm("vm-g")];
    limited.costs = new AzureThrottledError(429, 600_000);
    expect((await runAzure(limited)).outcome.status).toBe("partial");
    await db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .eq("connection_id", azureA)
      .eq("status", "queued");
    expect((await read(a1)).outcome.status).toBe("succeeded");
    // Graph signs in no more: Azure reads, and its connection stays as it was.
    const app = graph.tenants.get(T1)!.apps[APP]!;
    app.signIn = "secret_expired";
    expect((await read(a1)).outcome.status).toBe("failed");
    delete app.signIn;
    await sql`delete from private.provider_quota_waits`;
    await sql`update public.cloud_connections set capabilities = capabilities - 'costs' where id = ${azureA}`;
    const ok = new ScriptedReader();
    ok.tenantId = T1;
    ok.graph = [vm("vm-g")];
    expect((await runAzure(ok)).outcome.capabilityResults.inventory?.status).toBe("succeeded");
    const { data } = await db.from("cloud_connections").select("status").eq("id", azureA).single();
    expect(data!.status).not.toBe("error");
    expect(await names(a1, "user")).toContain("Mila Adams");
    await read(a1);
  });

  describe("the answer to storing a list gets lost (C-11)", () => {
    const losing = (when: "stored" | "stored later") => {
      let lost = 0;
      let release: (() => Promise<unknown>) | null = null;
      const faulty: typeof fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/rpc/sync_commit_directory") && String(init?.body).includes('"group"')) {
          lost++;
          if (when === "stored") await fetch(input, init);
          else release = () => fetch(input, init);
          throw new TypeError("fetch failed");
        }
        // The database finishes while the job writes the state of the connection.
        if (release && url.includes("/cloud_connections") && init?.method === "PATCH") {
          const finish = release;
          release = null;
          await finish();
        }
        return fetch(input, init);
      };
      return { client: (l: string) => leaseClient(l, faulty), fetch: faulty, lost: () => lost };
    };
    const workWith = async (c: Conn, client: typeof leaseClient) => {
      const jobId = await queue(c);
      return (await processNextJob({
        db,
        leaseClient: client,
        workerId: "graph-test",
        readerFactory: async () => {
          throw new Error("a Graph job must never build an Azure reader");
        },
        graphReaderFactory: readerFactory,
        heartbeatMs: 60_000,
        log: (m) => logs.push(m),
      }))!.jobId === jobId
        ? jobId
        : Promise.reject(new Error("another job was claimed"));
    };

    it.each(["stored", "stored later"] as const)("%s: the list has its new date", async (when) => {
      const t = graph.tenants.get(T1)!;
      const before = (await caps(c1)).directory_groups!.lastCompleteAt!;
      t.groups.push(group(id(60), "Stored without an answer"));
      const faulty = losing(when);
      try {
        const jobId = await workWith(c1, faulty.client);
        expect(faulty.lost()).toBe(1);
        expect(await names(c1, "group")).toContain("Stored without an answer");
        const [stored] = await sql<{ at: Date }[]>`
          select max(last_seen_at) at from public.directory_objects
           where connection_id = ${c1.id} and object_type = 'group'`;
        const now = (await caps(c1)).directory_groups!;
        expect(now).toMatchObject({
          status: "available",
          lastCompleteAt: stored!.at.toISOString(),
        });
        expect(Date.parse(now.lastCompleteAt!)).toBeGreaterThan(Date.parse(before));
        expect(await row(c1)).toMatchObject({ status: "active", status_message: null });
        const [job] = await sql<{ status: string }[]>`
          select status from public.sync_jobs where id = ${jobId}`;
        // What this job knows of itself: only a confirmed list is a success.
        expect(job!.status).toBe(when === "stored" ? "succeeded" : "partial");
      } finally {
        t.groups.pop();
        await cancelQueued(c1);
        await read(c1);
      }
    });

    it.each([
      ["for a while", 2],
      ["while the database refuses twice", 3],
      ["at all", Infinity],
    ])(
      "and the stored state cannot be read %s: the new date is never overwritten",
      async (_w, n) => {
        const t = graph.tenants.get(T1)!;
        const before = (await caps(c1)).directory_groups!.lastCompleteAt!;
        t.groups.push(group(id(61), "Stored, then nothing could be read"));
        const lost = losing("stored");
        let refused = 0;
        const client = (lease: string) =>
          leaseClient(lease, (input, init) => {
            const url = String(input instanceof Request ? input.url : input);
            if (lost.lost() && /select=capabilities/.test(url) && refused < n) {
              refused++;
              // An interrupted connection is repeated by the client itself, an answer is not.
              return n > 2
                ? Promise.resolve(Response.json({ code: "XX000", message: "" }, { status: 500 }))
                : Promise.reject(new TypeError("fetch failed"));
            }
            return lost.fetch(input, init);
          });
        try {
          const jobId = await workWith(c1, client);
          expect(refused).toBeGreaterThanOrEqual(2);
          const now = (await caps(c1)).directory_groups!;
          expect(Date.parse(now.lastCompleteAt!)).toBeGreaterThan(Date.parse(before));
          expect(now.status).toBe("available");
          const [job] = await sql<{ status: string }[]>`
          select status from public.sync_jobs where id = ${jobId}`;
          // Of three refusals the first one hides whether the list was stored, so the job is not
          // a full success; the last step comes through at its third attempt. Otherwise it is repeated.
          expect(job!.status).toBe({ 2: "succeeded", 3: "partial" }[n] ?? "queued");
        } finally {
          t.groups.pop();
          await cancelQueued(c1);
          await read(c1);
        }
      },
    );

    it("not stored: the list keeps its earlier date and is named", async () => {
      const before = (await caps(c1)).directory_groups!.lastCompleteAt;
      const client = (lease: string) =>
        leaseClient(lease, (input, init) =>
          String(input).includes("/rpc/sync_commit_directory") &&
          String(init?.body).includes('"group"')
            ? Promise.reject(new TypeError("fetch failed"))
            : fetch(input, init),
        );
      await workWith(c1, client);
      expect((await caps(c1)).directory_groups).toMatchObject({
        status: "error",
        lastCompleteAt: before,
      });
      expect((await row(c1)).status).toBe("degraded");
      await cancelQueued(c1);
      await read(c1);
    });
  });

  it("a job another worker took over stores nothing more (F-501)", async () => {
    const jobId = await queue(c1);
    const t = graph.tenants.get(T1)!;
    t.groups.push(group(id(15), "Taken over group"));
    let taken = false;
    const factory = createGraphReaderFactory({
      tokenProvider: graph.tokenProvider,
      transport: {
        maxRetries: 0,
        fetch: async (input, init) => {
          if (String(input).includes("/groups") && !taken) {
            taken = true;
            await sql`update public.sync_jobs
                         set claim_generation = claim_generation + 1, locked_by = 'another-worker'
                       where id = ${jobId}`;
          }
          return graph.fetch(input, init);
        },
      },
    });
    const before = await row(c1);
    await work(jobId, factory);
    t.groups.pop();
    expect(taken).toBe(true);
    expect(await names(c1, "group")).not.toContain("Taken over group");
    const after = await row(c1);
    expect(after.last_successful_sync_at).toBe(before.last_successful_sync_at);
    // The user list was stored completely before the takeover, so its date went with it; the
    // lists after it keep theirs.
    const [was, is] = [before, after].map((r) => r.capabilities as Record<string, unknown>);
    expect({ ...is, directory_users: null }).toEqual({ ...was, directory_users: null });
    const [stored] = await sql<{ at: Date }[]>`
      select max(last_seen_at) at from public.directory_objects
       where connection_id = ${c1.id} and object_type = 'user'`;
    expect(is!.directory_users).toEqual({
      status: "available",
      checkedAt: stored!.at.toISOString(),
      lastCompleteAt: stored!.at.toISOString(),
    });
    expect(is!.directory_users).not.toEqual(was!.directory_users);
    // The new holder decides the outcome; the former one leaves the job running.
    const [job] = await sql<{ status: string; locked_by: string }[]>`
      select status, locked_by from public.sync_jobs where id = ${jobId}`;
    expect(job).toEqual({ status: "running", locked_by: "another-worker" });
    await sql`update public.sync_jobs set status = 'cancelled' where id = ${jobId}`;
  });

  it("a worker that stopped for good leaves no unread list as current", async () => {
    const before = await caps(c1);
    expect(before.directory_groups!.status).toBe("available");
    const jobId = await queue(c1);
    let stopped = false;
    let recovered: number | null = null;
    const factory = createGraphReaderFactory({
      tokenProvider: graph.tokenProvider,
      transport: {
        maxRetries: 0,
        fetch: async (input, init) => {
          if (String(input).includes("/groups") && !stopped) {
            stopped = true;
            // As maintenance finds it later: no sign of life, and no attempt left.
            await sql`update public.sync_jobs
                         set attempts = max_attempts, heartbeat_at = now() - interval '1 hour'
                       where id = ${jobId}`;
            recovered = (await db.rpc("recover_stale_sync_jobs")).data;
          }
          return graph.fetch(input, init);
        },
      },
    });
    const res = await work(jobId, factory);
    expect(recovered).toBe(1);
    expect(res.recorded).toBe(false);
    const after = await caps(c1);
    // The user list was read by this job; the others only by an earlier one.
    expect(after.directory_users!.status).toBe("available");
    expect(after.directory_users!.lastCompleteAt).not.toBe(before.directory_users!.lastCompleteAt);
    const c = (
      await new LiveRepository(owner2.client, org2, owner2.id).listGraphConnections(c1.clientId)
    ).find((x) => x.id === c1.id)!;
    for (const type of ["group", "application", "service_principal"] as const)
      expect(directoryRead(c, type, new Date(), 48)).toMatchObject({
        state: "outdated",
        message: "The last synchronization stopped before this list was read.",
        hasCompleteRead: true,
      });
    expect(directoryRead(c, "group", new Date(), 48).lastCompleteAt).toBe(
      before.directory_groups!.lastCompleteAt,
    );
    // The connection stays on the schedule, and a complete read clears it.
    expect((await row(c1)).status).toBe("active");
    expect((await read(c1)).outcome.status).toBe("succeeded");
    expect(await unlimited(c1)).toEqual(Array(8).fill("available"));
  });

  it("a worker error outside the engine, at the last attempt, does the same", async () => {
    const jobId = await queue(c1);
    await sql`update public.sync_jobs set attempts = max_attempts - 1 where id = ${jobId}`;
    // The clock of the earlier worker was ahead: its date says nothing about this job.
    await sql`update public.cloud_connections
                 set capabilities = jsonb_set(capabilities, '{directory_users,checkedAt}',
                                              to_jsonb(now() + interval '4 minutes'))
               where id = ${c1.id}`;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await work(jobId, async () => {
      throw new Error("not a provider answer");
    });
    errors.mockRestore();
    expect(res.outcome.status).toBe("failed");
    const [job] = await sql<{ status: string }[]>`
      select status from public.sync_jobs where id = ${jobId}`;
    expect(job!.status).toBe("failed");
    expect(Object.values(await caps(c1)).map((x) => x.status)).toEqual(Array(9).fill("error"));
    expect((await read(c1)).outcome.status).toBe("succeeded");
  });

  it("a list read only by an earlier attempt of the job is not current either", async () => {
    const jobId = await queue(c1);
    let stopped = false;
    const factory = createGraphReaderFactory({
      tokenProvider: graph.tokenProvider,
      transport: {
        maxRetries: 0,
        fetch: async (input, init) => {
          if (String(input).includes("/groups") && !stopped) {
            stopped = true;
            await sql`update public.sync_jobs set heartbeat_at = now() - interval '1 hour'
                       where id = ${jobId}`;
            await db.rpc("recover_stale_sync_jobs");
          }
          return graph.fetch(input, init);
        },
      },
    });
    expect((await work(jobId, factory)).recorded).toBe(false);
    const first = await caps(c1);
    expect(first.directory_users!.status).toBe("available");
    const [job] = await sql<{ status: string }[]>`
      update public.sync_jobs set run_after = '2000-01-01', attempts = max_attempts - 1
       where id = ${jobId} returning status`;
    expect(job!.status).toBe("queued");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await work(jobId, async () => {
      throw new Error("not a provider answer");
    });
    errors.mockRestore();
    const last = await caps(c1);
    expect(last.directory_users!.status).toBe("error");
    expect(last.directory_users!.lastCompleteAt).toBe(first.directory_users!.lastCompleteAt);
    expect((await read(c1)).outcome.status).toBe("succeeded");
  });

  it("recovering a job while its connection is being disconnected blocks neither", async () => {
    const jobId = await queue(c1);
    await sql`update public.sync_jobs
                 set status = 'running', attempts = max_attempts, started_at = now(),
                     locked_at = now() - interval '1 hour'
               where id = ${jobId}`;
    // Disconnecting locks the connection first and its jobs afterwards; recovery the other way.
    let recovery: PromiseLike<{ data: number | null; error: unknown }> | undefined;
    await sql.begin(async (tx) => {
      await tx`select 1 from public.cloud_connections where id = ${c1.id} for update`;
      recovery = Promise.resolve(db.rpc("recover_stale_sync_jobs"));
      await new Promise((r) => setTimeout(r, 200));
      await tx`update public.sync_jobs set status = 'cancelled'
                where connection_id = ${c1.id} and status in ('queued', 'running')`;
    });
    expect(await recovery).toMatchObject({ data: 1, error: null });
    const [job] = await sql<{ status: string }[]>`
      select status from public.sync_jobs where id = ${jobId}`;
    expect(job!.status).toBe("failed");
    // It was locked and then not disconnected: the next maintenance run marks the lists, except
    // one that another job read in between.
    const retry = await work(
      await queue(c1, { trigger: "retry", retry_capabilities: ["directory_users"] }),
    );
    expect(retry.outcome.status).toBe("succeeded");
    await db.rpc("enqueue_scheduled_syncs");
    const marked = await row(c1);
    const states = await caps(c1);
    expect(states.directory_users!.status).toBe("available");
    for (const cap of ["groups", "applications", "service_principals"])
      expect([cap, states[`directory_${cap}`]!.status]).toEqual([cap, "error"]);
    await db.rpc("enqueue_scheduled_syncs");
    expect((await row(c1)).updated_at).toBe(marked.updated_at);
    await sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`;
    expect((await read(c1)).outcome.status).toBe("succeeded");
    await db.rpc("enqueue_scheduled_syncs");
    expect(await unlimited(c1)).toEqual(Array(8).fill("available"));
    await sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`;
  });

  it("a connection disconnected during the read stores nothing more", async () => {
    const jobId = await queue(c1);
    const t = graph.tenants.get(T1)!;
    t.groups.push(group(id(14), "Late group"));
    let revoked = false;
    const factory = createGraphReaderFactory({
      tokenProvider: graph.tokenProvider,
      transport: {
        maxRetries: 0,
        fetch: async (input, init) => {
          if (String(input).includes("/groups") && !revoked) {
            revoked = true;
            await sql`update public.cloud_connections set status = 'disabled' where id = ${c1.id}`;
          }
          return graph.fetch(input, init);
        },
      },
    });
    const res = await work(jobId, factory);
    t.groups.pop();
    expect(res.outcome.status).toBe("failed");
    expect(await names(c1, "group")).not.toContain("Late group");
    const c = await row(c1);
    expect(c.status).toBe("disabled");
    expect(c.disconnected_at).toBeTruthy();
  });
});
