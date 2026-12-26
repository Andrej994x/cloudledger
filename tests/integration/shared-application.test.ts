import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyAuthError } from "@/lib/cloud/providers/azure/auth";
import { GraphReadClient } from "@/lib/cloud/providers/graph/reader";
import { GraphTransport } from "@/lib/cloud/providers/graph/transport";
import { azureHealth, graphHealth } from "@/lib/domain/access-health";
import { LiveRepository } from "@/lib/data/live-repository";
import { loadCredential } from "@/lib/encryption/vault";
import { createGraphReaderFactory } from "@/lib/sync/graph-reader";
import { runControlledSync } from "@/lib/sync/controlled-sync";
import { processNextJob } from "@/lib/sync/worker";
import type * as GraphAccess from "@/server/graph-access";
import { group, MockGraph, REQUIRED, user } from "../graph/mock-graph";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  leaseClient,
  rawDb,
  type Db,
  type TestUser,
} from "./helpers";
import { currentSubscription, ScriptedReader, setSubscription, vm } from "./scripted-reader";

/**
 * One App Registration for Azure and Microsoft Graph (GR-11, plan 3.9) through the real Server
 * Functions, the member's own database session and row level security, the real sealed copies and
 * the production worker. Microsoft is synthetic: one directory of applications and secrets
 * (tests/graph/mock-graph.ts) answers the sign-in of both services. Nothing here verifies the
 * real service.
 */
let caller: TestUser;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async (): Promise<Db> => caller.client,
  getAuthenticatedUser: async () => ({ id: caller.id }),
}));
vi.mock("@/server/mfa", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  hasRecentMfa: async () => true,
}));

const TENANT = randomUUID();
const entra = new MockGraph();
interface Credentials {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}
/** Azure's side of the same sign-in; `role` is whether Reader is assigned to the application. */
const azureRole = { assigned: true };
const signIn = (c: Credentials) => entra.signIn(c.tenantId, c.clientId, c.clientSecret);
const checkAzureAccess = vi.fn(async (c: Credentials) => {
  const res = signIn(c);
  if ("error" in res) {
    const e = classifyAuthError(new Error(res.error));
    return { ok: false, reason: e.reason, message: e.message, signIn: "rejected" };
  }
  return {
    ok: true,
    subscriptions: azureRole.assigned
      ? [{ subscriptionId: currentSubscription(), displayName: "Sub", state: "Enabled" }]
      : [],
    capabilities: {},
  };
});
vi.mock("@/server/azure-access", () => ({ checkAzureAccess }));
vi.mock("@/server/graph-access", async (orig) => {
  const real = await orig<typeof GraphAccess>();
  return {
    ...real,
    checkGraphAccess: (c: Credentials) =>
      real.checkGraphAccess(
        c,
        new GraphReadClient(
          new GraphTransport(entra.tokenProvider(c), {
            fetch: (input, init) => entra.fetch(input, init),
            maxRetries: 0,
            sleep: async () => {},
          }),
        ),
      ),
  };
});
const { connectSharedApplication, connectWithStoredApplication, replaceSharedSecret } =
  await import("@/server/shared-application-actions");
const { connectMicrosoftGraph } = await import("@/server/graph-connection-actions");

const db = admin();
const sql = rawDb();
let owner: TestUser;
let limited: TestUser;
let foreign: TestUser;
let org: string;
let foreignOrg: string;
let alpha: string;
let beta: string;
let gamma: string;

async function client(orgId: string, name: string) {
  const { data, error } = await db
    .from("clients")
    .insert({ organization_id: orgId, name })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
/** An application in the synthetic tenant, with the Graph permissions it was given. */
function application(permissions: string[] = [...REQUIRED]) {
  const id = randomUUID();
  const app = { secret: `mock-secret-${id}`, permissions };
  entra.tenants.get(TENANT)!.apps[id] = app;
  return { id, app: entra.tenants.get(TENANT)!.apps[id]!, secret: app.secret };
}
const input = (clientId: string, a: { id: string; secret: string }, confirmed: string[] = []) =>
  ({
    clientId,
    displayName: "Shared",
    tenantId: TENANT,
    applicationId: a.id,
    clientSecret: a.secret,
    wholeTenant: true,
    sharedIdentity: true,
    confirmed,
  }) as Parameters<typeof connectSharedApplication>[0];
async function row(id: string) {
  const { data, error } = await db.from("cloud_connections").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}
const secretOf = async (id: string) =>
  (await loadCredential(id).catch(() => null))?.clientSecret ?? null;
const envelope = async (id: string) =>
  (
    await sql`select revision::int, ciphertext, iv from private.cloud_credentials
              where connection_id = ${id}`
  )[0] ?? null;
const jobsOf = async (id: string) =>
  (
    await sql<{ j: string }[]>`select kind || ':' || status as j from public.sync_jobs
                                where connection_id = ${id} order by created_at, id`
  ).map((r) => r.j);
async function connections(clientId: string) {
  const { data } = await db.from("cloud_connections").select("id").eq("client_id", clientId);
  return data!.length;
}

const graphReaders = createGraphReaderFactory({
  tokenProvider: entra.tokenProvider,
  transport: {
    fetch: (i, init) => entra.fetch(i, init),
    maxRetries: 0,
    sleep: async () => {},
  },
});
/** Runs every queued job with the production worker; each reader signs in with its own copy. */
async function work() {
  const done: Record<string, string> = {};
  for (;;) {
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "shared-test",
      readerFactory: async (c) => {
        const stored = await loadCredential(c.id);
        const answer = signIn({
          tenantId: c.external_tenant_id!,
          clientId: c.application_id!,
          clientSecret: stored!.clientSecret,
        });
        if ("error" in answer) throw classifyAuthError(new Error(answer.error));
        const reader = new ScriptedReader();
        reader.tenantId = TENANT;
        reader.graph = [vm("vm-shared")];
        return reader;
      },
      graphReaderFactory: graphReaders,
      heartbeatMs: 60_000,
      log: () => {},
    });
    if (!res) return done;
    const { data } = await db
      .from("sync_jobs")
      .select("connection_id")
      .eq("id", res.jobId)
      .single();
    done[data!.connection_id] = res.outcome.status;
  }
}
/** Follow-ups and retries of one test are not run by the next. */
const settle = () =>
  sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`.then(() => {});

/** The state each service shows on the connections page. */
async function shown(azureId: string, graphId: string) {
  const repo = new LiveRepository(owner.client as never, org, owner.id);
  const [az, gr] = await Promise.all([repo.listConnections(), repo.listGraphConnections()]);
  return [
    azureHealth(
      az.find((c) => c.id === azureId)!,
      { total: 1, monitored: 1, waiting: 0 },
    ).state,
    graphHealth(gr.find((c) => c.id === graphId)!).state,
  ];
}
/** What the person does next for Azure: chooses the subscriptions found and starts the first read. */
async function chooseAll(azureId: string) {
  // Until then nothing of Azure is queued, and nothing can be.
  expect(await jobsOf(azureId)).toEqual([]);
  const { data } = await caller.client
    .from("cloud_subscriptions")
    .select("id, choice, is_selected")
    .eq("connection_id", azureId);
  expect(data!.map((s) => [s.choice, s.is_selected])).toEqual([["waiting", false]]);
  const ids = data!.map((s) => s.id);
  const early = await caller.client.rpc("request_sync", { p_connection_id: azureId });
  expect(early.error?.message).toBe("Choose which subscriptions to monitor first");
  const { error } = await caller.client.rpc("choose_subscriptions", {
    p_connection_id: azureId,
    p_seen: Object.fromEntries(ids.map((id) => [id, "waiting"])),
    p_seen_new_subscriptions: "ask",
    p_monitored: ids,
    p_new_subscriptions: "ask",
  });
  expect(error).toBeNull();
  const sync = await caller.client.rpc("request_sync", { p_connection_id: azureId });
  expect(sync.error).toBeNull();
}
async function shared(clientId: string) {
  const a = application();
  const res = await connectSharedApplication(input(clientId, a, CONFIRMED));
  if (!res.ok || !res.azure.connected || !res.graph.connected) throw new Error(JSON.stringify(res));
  expect(res.azure).toMatchObject({ next: "choose", syncQueued: false });
  await chooseAll(res.azure.connectionId);
  return { ...a, azureId: res.azure.connectionId, graphId: res.graph.connectionId };
}
const CONFIRMED: ("tenant_in_other_clients" | "unseen_clients" | "other_tenant")[] = [
  "tenant_in_other_clients",
  "unseen_clients",
  "other_tenant",
];
const remove = async (...ids: string[]) => {
  await sql`delete from public.cloud_connections where id = any(${ids}::uuid[])`;
};

beforeAll(async () => {
  await settle();
  [owner, limited, foreign] = await Promise.all([
    createTestUser("shared-owner"),
    createTestUser("shared-limited"),
    createTestUser("shared-foreign"),
  ]);
  [org, foreignOrg] = await Promise.all([
    createOrg(owner, "Shared application"),
    createOrg(foreign, "Shared elsewhere"),
  ]);
  alpha = await client(org, "Shared Alpha");
  beta = await client(org, "Shared Beta");
  gamma = await client(foreignOrg, "Shared Gamma");
  await addMember(org, limited, "admin", "restricted", [beta]);
  entra.tenant(TENANT, {
    users: [user(randomUUID(), "Mila Adams", "shared.example")],
    groups: [group(randomUUID(), "Operators")],
  });
  setSubscription(randomUUID());
}, 60_000);
beforeEach(async () => {
  caller = owner;
  azureRole.assigned = true;
  // The limit on connection attempts is real here; these users start each test without attempts.
  await sql`delete from private.rate_limits
             where ${[owner.id, limited.id, foreign.id]}::text[] && string_to_array(key, ':')`;
  await settle();
});
afterAll(async () => {
  await settle();
  await sql.end();
});

describe("Microsoft Graph for an existing Azure connection", () => {
  /**
   * The order of the first live test (plan 7.4): an organization with one Azure connection that has
   * been read, whose cost retry waits; Graph is added without a secret; then exactly one
   * controlled job. Microsoft is synthetic here.
   */
  it("the order of the live test: no secret, one controlled Graph job, Azure unchanged", async () => {
    const person = await createTestUser("shared-live-order");
    caller = person;
    const orgId = await createOrg(person, "Shared live order");
    const clientId = await client(orgId, "Shared live client");
    const a = application([]);
    const first = await connectSharedApplication(input(clientId, a));
    if (!first.ok || !first.azure.connected) throw new Error(JSON.stringify(first));
    const azureId = first.azure.connectionId;
    await chooseAll(azureId);
    await work();
    await sql`update public.cloud_connections
                 set status = 'degraded', status_message = '1 capability incomplete: costs'
               where id = ${azureId}`;
    const waiting = await db.from("sync_jobs").insert({
      organization_id: orgId,
      client_id: clientId,
      connection_id: azureId,
      kind: "costs",
      trigger: "retry",
      priority: 5,
    });
    expect(waiting.error).toBeNull();
    /**
     * The connection, its stored secret, jobs, subscriptions and resources, every column. Left out:
     * `shared_application`, the one intended change, and the time of the change itself.
     */
    const azureState = async () =>
      JSON.stringify(
        await sql`
          select to_jsonb(c) - 'shared_application' - 'updated_at' as connection,
                 (select to_jsonb(k) from private.cloud_credentials k where k.connection_id = c.id) as secret,
                 (select jsonb_agg(to_jsonb(j) order by j.id) from public.sync_jobs j where j.connection_id = c.id) as jobs,
                 (select jsonb_agg(to_jsonb(s) order by s.id) from public.cloud_subscriptions s where s.connection_id = c.id) as subscriptions,
                 (select jsonb_agg(to_jsonb(r) order by r.id) from public.resources r where r.client_id = c.client_id) as resources
            from public.cloud_connections c where c.id = ${azureId}`,
      );
    const before = await azureState();
    expect(before).toContain('"kind":"costs"');
    expect(before).toContain("vm-shared");
    const add = (confirmed: typeof CONFIRMED) =>
      connectWithStoredApplication({
        sourceId: azureId,
        displayName: "Live order (Microsoft Graph)",
        sharedIdentity: true,
        wholeTenant: true,
        confirmed,
      });

    // Before the permissions and the consent: refused, and nothing is stored or marked as shared.
    expect(await add(CONFIRMED)).toMatchObject({
      ok: false,
      health: { graph: { state: "missing_access" } },
    });
    expect(await connections(clientId)).toBe(1);
    expect((await row(azureId)).shared_application).toBe(false);
    expect(await azureState()).toBe(before);

    a.app.permissions = [...REQUIRED];
    const added = await add(CONFIRMED);
    if (!added.ok || !added.graph?.connected) throw new Error(JSON.stringify(added));
    expect(JSON.stringify(added)).not.toContain(a.secret);
    const graphId = added.graph.connectionId;
    expect(await secretOf(graphId)).toBe(a.secret);
    expect(await jobsOf(graphId)).toEqual(["identity:queued"]);
    expect(await azureState()).toBe(before);

    // The controlled command accepts exactly this job and never opens an Azure reader.
    const [job] = await sql<{ id: string }[]>`
      select id from public.sync_jobs where connection_id = ${graphId}`;
    const run = (preflight: boolean) =>
      runControlledSync({
        db,
        sql,
        leaseClient,
        workerId: "shared-controlled",
        readerFactory: async () => {
          throw new Error("Azure must not be read");
        },
        graphReaderFactory: graphReaders,
        args: { connectionId: graphId, jobId: job!.id, preflight },
        log: () => {},
      });
    expect((await run(true)).run).toBeUndefined();
    expect(await jobsOf(graphId)).toEqual(["identity:queued"]);
    expect((await run(false)).run).toMatchObject({
      recorded: true,
      status: "succeeded",
      queueUnchanged: true,
      followUpJobs: 0,
    });
    expect(await azureState()).toBe(before);
    const [{ n }] = await sql<{ n: number }[]>`
      select count(*)::int n from public.directory_objects where connection_id = ${graphId}`;
    expect(n).toBeGreaterThan(0);
    await expect(run(false)).rejects.toThrow(/queued, untouched/);
  }, 60_000);

  it("is added with the stored secret; the Azure connection keeps everything", async () => {
    const a = application();
    // The Azure connection as it exists today: created on its own, read and with a queued job.
    const azureOnly = await (async () => {
      a.app.permissions = [];
      const res = await connectSharedApplication(input(alpha, a));
      if (!res.ok || !res.azure.connected) throw new Error(JSON.stringify(res));
      expect(res.graph).toMatchObject({ connected: false, health: { state: "missing_access" } });
      return res.azure.connectionId;
    })();
    expect((await row(azureOnly)).shared_application).toBe(false);
    await chooseAll(azureOnly);
    expect((await work())[azureOnly]).toMatch(/succeeded|partial/);
    await settle();
    await caller.client.rpc("request_sync", { p_connection_id: azureOnly, p_kind: "costs" });
    const resources = () =>
      sql`select to_jsonb(r) as r from public.resources r where connection_id = ${azureOnly} order by id`;
    const before = {
      row: await row(azureOnly),
      envelope: await envelope(azureOnly),
      jobs: await jobsOf(azureOnly),
      resources: await resources(),
    };
    expect(before.resources.length).toBeGreaterThan(0);

    const add = () =>
      connectWithStoredApplication({
        sourceId: azureOnly,
        displayName: "Entra",
        wholeTenant: true,
        sharedIdentity: true,
      });
    // Consent is still missing: only Graph is refused and nothing is stored.
    expect(await add()).toMatchObject({
      ok: false,
      health: { graph: { state: "missing_access" } },
    });
    expect(await connections(alpha)).toBe(1);
    a.app.permissions = [...REQUIRED];
    const res = await add();
    if (!res.ok || !res.graph?.connected) throw new Error(JSON.stringify(res));
    const graphId = res.graph.connectionId;

    const after = await row(azureOnly);
    expect({ ...after, updated_at: 0, shared_application: 0 }).toEqual({
      ...before.row,
      updated_at: 0,
      shared_application: 0,
    });
    expect(await envelope(azureOnly)).toEqual(before.envelope);
    expect(await jobsOf(azureOnly)).toEqual(before.jobs);
    expect(await resources()).toEqual(before.resources);
    // Two sealed copies of one secret: different envelopes, each bound to its connection.
    expect(await envelope(graphId)).not.toEqual(before.envelope);
    expect([await secretOf(azureOnly), await secretOf(graphId)]).toEqual([a.secret, a.secret]);

    const done = await work();
    expect(done[graphId]).toBe("succeeded");
    const { data: directory } = await db
      .from("directory_objects")
      .select("display_name")
      .eq("connection_id", graphId);
    expect(directory!.map((d) => d.display_name).sort()).toEqual(["Mila Adams", "Operators"]);
    await remove(azureOnly, graphId);
  }, 60_000);
});

describe("one application, two independent services", () => {
  it("a problem of one service leaves the status and the jobs of the other alone", async () => {
    const s = await shared(alpha);
    await work();
    expect((await shown(s.azureId, s.graphId))[1]).toBe("ok");
    // Consent for one list is revoked: Graph says so, Azure is as it was.
    const azureStatus = (await row(s.azureId)).status;
    s.app.permissions = s.app.permissions.filter((p) => p !== "Group.ReadBasic.All");
    await settle();
    await caller.client.rpc("request_sync", { p_connection_id: s.graphId, p_kind: "identity" });
    await work();
    expect((await shown(s.azureId, s.graphId))[1]).toBe("missing_access");
    expect((await row(s.azureId)).status).toBe(azureStatus);
    // The secret is deleted in Microsoft Entra: that is shared, so both stop and both say so.
    s.app.secret = "rotated-elsewhere";
    await settle();
    for (const [id, kind] of [
      [s.graphId, "identity"],
      [s.azureId, "full"],
    ] as const)
      await caller.client.rpc("request_sync", { p_connection_id: id, p_kind: kind });
    await work();
    expect(await shown(s.azureId, s.graphId)).toEqual(["sign_in_failed", "sign_in_failed"]);
    await remove(s.azureId, s.graphId);
  }, 60_000);

  it("replacing the secret changes both copies or neither", async () => {
    const s = await shared(alpha);
    const before = [await envelope(s.azureId), await envelope(s.graphId)];
    const wrong = await replaceSharedSecret({
      connectionId: s.graphId,
      clientSecret: "TEST_ONLY_wrong",
      secretExpiresOn: "",
    });
    expect(wrong).toMatchObject({
      ok: false,
      health: { azure: { state: "sign_in_failed" }, graph: { state: "sign_in_failed" } },
    });
    expect([await envelope(s.azureId), await envelope(s.graphId)]).toEqual(before);

    s.app.secret = "TEST_ONLY_second";
    const res = await replaceSharedSecret({
      connectionId: s.graphId,
      clientSecret: "TEST_ONLY_second",
      secretExpiresOn: "2027-06-01",
    });
    expect(res).toMatchObject({ ok: true, azure: { problem: null }, graph: { problem: null } });
    for (const id of [s.azureId, s.graphId]) {
      expect(await secretOf(id)).toBe("TEST_ONLY_second");
      expect((await row(id)).credential_expires_at).toMatch(/^2027-06-01/);
    }
    // A single copy cannot be replaced, whichever way it is tried.
    const one = await caller.client.rpc("replace_connection_credential", {
      p_connection_id: s.azureId,
      p_key_version: 1,
      p_iv: "iv",
      p_auth_tag: "tag",
      p_ciphertext: "ct",
    });
    expect(one.error?.code).toBe("CLG02");
    const done = await work();
    expect(done[s.graphId]).toBe("succeeded");
    expect(done[s.azureId]).toMatch(/succeeded|partial/);
    await remove(s.azureId, s.graphId);
  }, 60_000);

  it("of two replacements at the same moment the older check never wins (CX-X-03)", async () => {
    const s = await shared(alpha);
    const replaceWith = (clientSecret: string) =>
      replaceSharedSecret({ connectionId: s.azureId, clientSecret, secretExpiresOn: "" });
    // The first administrator's check is answered, but not stored yet, when the second one is done.
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    s.app.secret = "TEST_ONLY_older";
    const answer = await checkAzureAccess({
      tenantId: TENANT,
      clientId: s.id,
      clientSecret: "TEST_ONLY_older",
    });
    checkAzureAccess.mockImplementationOnce(async () => {
      await waiting;
      return answer;
    });
    const older = replaceWith("TEST_ONLY_older");
    await vi.waitFor(() => expect(checkAzureAccess).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 300));
    s.app.secret = "TEST_ONLY_newer";
    expect(await replaceWith("TEST_ONLY_newer")).toMatchObject({ ok: true });
    release();
    expect(await older).toMatchObject({ ok: false });
    for (const id of [s.azureId, s.graphId]) expect(await secretOf(id)).toBe("TEST_ONLY_newer");
    await remove(s.azureId, s.graphId);
  }, 60_000);

  it("a replacement and a disconnect at the same moment never leave a half state", async () => {
    for (let i = 0; i < 5; i++) {
      const s = await shared(alpha);
      const next = `TEST_ONLY_race_${i}`;
      const old = s.secret;
      s.app.secret = next;
      const [replaced, revoked] = await Promise.all([
        replaceSharedSecret({ connectionId: s.azureId, clientSecret: next, secretExpiresOn: "" }),
        caller.client.rpc("revoke_connection_access", { p_connection_id: s.graphId }),
      ]);
      expect(revoked.error).toBeNull();
      expect((await row(s.graphId)).status).toBe("disabled");
      expect(await envelope(s.graphId)).toBeNull();
      expect(await secretOf(s.azureId)).toBe(replaced.ok ? next : old);
      await remove(s.azureId, s.graphId);
    }
  }, 60_000);

  it("disconnecting either one leaves the other working, and it can be resumed", async () => {
    const s = await shared(alpha);
    await work();
    await settle();
    for (const [off, on, kind] of [
      [s.graphId, s.azureId, "full"],
      [s.azureId, s.graphId, "identity"],
    ] as const) {
      const kept = await envelope(on);
      await caller.client.rpc("request_sync", { p_connection_id: on, p_kind: kind });
      const { error } = await caller.client.rpc("revoke_connection_access", {
        p_connection_id: off,
      });
      expect(error).toBeNull();
      expect(await envelope(off)).toBeNull();
      expect(await envelope(on)).toEqual(kept);
      const text = (await row(off)).status_message!;
      expect(text).toMatch(/Connect it again/);
      expect((await work())[on]).toMatch(/succeeded|partial/);
      const res = await connectWithStoredApplication({
        sourceId: on,
        displayName: "ignored",
        wholeTenant: true,
        sharedIdentity: true,
      });
      expect(res.ok).toBe(true);
      expect((await row(off)).status).toBe("pending");
      expect(await secretOf(off)).toBe(s.secret);
      const { count } = await db
        .from(kind === "full" ? "directory_objects" : "resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", off);
      expect(count).toBeGreaterThan(0);
      await settle();
    }
    // Deleting Azure takes its data only.
    const gone = await caller.client.from("cloud_connections").delete().eq("id", s.azureId);
    expect(gone.error).toBeNull();
    expect(await secretOf(s.graphId)).toBe(s.secret);
    await remove(s.graphId);
  }, 60_000);
});

describe("isolation", () => {
  it("an application is shared inside one client only", async () => {
    const s = await shared(alpha);
    const other = await connectSharedApplication(input(beta, s, CONFIRMED));
    expect(other).toMatchObject({ ok: false, field: "applicationId" });
    expect(await connections(beta)).toBe(0);
    const separate = await connectMicrosoftGraph({
      ...input(beta, s, CONFIRMED),
      displayName: "Entra",
    });
    expect(separate).toMatchObject({ ok: false, field: "applicationId" });
    expect(await connections(beta)).toBe(0);
    await remove(s.azureId, s.graphId);
  }, 60_000);

  it("nobody else can use, resume or replace the stored secret", async () => {
    const s = await shared(alpha);
    await owner.client.rpc("revoke_connection_access", { p_connection_id: s.graphId });
    const before = await envelope(s.azureId);
    checkAzureAccess.mockClear();
    const calls = entra.calls.length;
    for (const who of [limited, foreign]) {
      caller = who;
      const add = await connectWithStoredApplication({
        sourceId: s.azureId,
        displayName: "Entra",
        wholeTenant: true,
        sharedIdentity: true,
        confirmed: CONFIRMED,
      });
      expect(add).toMatchObject({ ok: false, field: "sourceId" });
      expect(JSON.stringify(add)).not.toContain(s.secret);
      const swap = await replaceSharedSecret({
        connectionId: s.azureId,
        clientSecret: "TEST_ONLY_other",
        secretExpiresOn: "",
      });
      expect(swap.ok).toBe(false);
      const direct = await who.client.rpc("get_shareable_credential" as never, {} as never);
      expect(direct.error).not.toBeNull();
    }
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(entra.calls.length).toBe(calls);
    expect(await envelope(s.azureId)).toEqual(before);
    expect((await row(s.graphId)).status).toBe("disabled");
    await remove(s.azureId, s.graphId);
  }, 60_000);

  it("another organization connects the same tenant with its own application", async () => {
    const s = await shared(alpha);
    caller = foreign;
    const own = application();
    const res = await connectSharedApplication(input(gamma, own, CONFIRMED));
    if (!res.ok || !res.azure.connected || !res.graph.connected)
      throw new Error(JSON.stringify(res));
    const { data } = await foreign.client.from("cloud_connections").select("id");
    expect(data!.map((r) => r.id).sort()).toEqual(
      [res.azure.connectionId, res.graph.connectionId].sort(),
    );
    await remove(s.azureId, s.graphId, res.azure.connectionId, res.graph.connectionId);
  }, 60_000);
});

describe("two applications stay possible", () => {
  it("Azure and Graph of one client with an application each share nothing", async () => {
    const forAzure = application([]);
    const first = await connectSharedApplication(input(alpha, forAzure));
    if (!first.ok || !first.azure.connected) throw new Error(JSON.stringify(first));
    const forGraph = application();
    const second = await connectMicrosoftGraph({
      ...input(alpha, forGraph, CONFIRMED),
      displayName: "Entra",
    });
    if (!second.ok) throw new Error(second.error);
    const rows = [await row(first.azure.connectionId), await row(second.connectionId)];
    expect(rows.map((r) => r.shared_application)).toEqual([false, false]);
    // Each secret is replaced on its own.
    const { error } = await caller.client.rpc("replace_connection_credential", {
      p_connection_id: second.connectionId,
      p_key_version: 1,
      p_iv: "iv",
      p_auth_tag: "tag",
      p_ciphertext: "ct",
    });
    expect(error).toBeNull();
    expect(await secretOf(first.azure.connectionId)).toBe(forAzure.secret);
    await remove(...rows.map((r) => r.id));
  }, 60_000);
});
