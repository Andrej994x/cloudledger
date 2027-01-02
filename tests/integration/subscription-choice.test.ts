import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { LiveRepository } from "@/lib/data/live-repository";
import { CHOICE_CHANGED } from "@/lib/data/repository";
import { decisionOf } from "@/lib/domain/subscription-choice";
import { runSyncJob } from "@/lib/sync/engine";
import { WORKER_CONTRACT } from "@/lib/sync/worker";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  storeFixtureCredential,
  type TestUser,
} from "./helpers";
import { ScriptedReader, setSubscription, TENANT, vm } from "./scripted-reader";

/**
 * Which subscriptions are read (owner request 2026-12-26): nothing before the first choice, a
 * subscription found later waits unless the connection includes new ones, and the choice belongs to
 * those who manage the connection. The real engine and the members' own sessions run against the
 * disposable database; Azure is a scripted reader that answers only for the subscriptions asked.
 */
const db = admin();
const sql = rawDb();
let owner: TestUser;
let viewer: TestUser;
let engineer: TestUser;
let limited: TestUser;
let foreign: TestUser;
let org: string;
let alpha: string;
let beta: string;

const client = async (organization_id: string, name: string) =>
  (await db.from("clients").insert({ organization_id, name }).select("id").single()).data!.id;

beforeAll(async () => {
  [owner, viewer, engineer, limited, foreign] = (await Promise.all(
    ["owner", "viewer", "engineer", "limited", "foreign"].map((n) => createTestUser(`choice-${n}`)),
  )) as [TestUser, TestUser, TestUser, TestUser, TestUser];
  org = await createOrg(owner, "Subscription choice");
  await createOrg(foreign, "Subscription choice elsewhere");
  alpha = await client(org, "Choice Alpha");
  beta = await client(org, "Choice Beta");
  await Promise.all([
    addMember(org, viewer, "viewer", "all"),
    addMember(org, engineer, "cloud_engineer", "all"),
    addMember(org, limited, "admin", "restricted", [beta]),
  ]);
}, 60_000);
afterAll(() => sql.end());

let connectionId: string;
let first: string;
let second: string;
let reader: ScriptedReader;
beforeEach(async () => {
  const { data, error } = await db
    .from("cloud_connections")
    .insert({
      organization_id: org,
      client_id: alpha,
      provider: "azure",
      display_name: "Choice",
      auth_method: "service_principal",
      external_tenant_id: TENANT,
      application_id: randomUUID(),
      status: "pending",
    })
    .select("id")
    .single();
  if (error) throw error;
  connectionId = data.id;
  await storeFixtureCredential(org, connectionId);
  [first, second] = [randomUUID(), randomUUID()];
  setSubscription(first);
  reader = new ScriptedReader();
  reader.scopeFilter = true;
  reader.extraSubscriptions = [second];
  const other = vm("vm-second");
  reader.graph = [
    vm("vm-first"),
    { ...other, id: other.id.replace(first, second), subscriptionId: second },
  ];
});

/** One run of the real engine, as the worker starts it for a job in the queue. */
async function run(kind: "full" | "validate" | "costs" = "full", trigger = "scheduled") {
  // One a person asked for is this one.
  await db
    .from("sync_jobs")
    .update({ status: "cancelled" })
    .eq("connection_id", connectionId)
    .eq("status", "queued");
  const job = await db
    .from("sync_jobs")
    .insert({
      organization_id: org,
      client_id: alpha,
      connection_id: connectionId,
      kind,
      trigger,
      status: "running",
      attempts: 1,
    })
    .select("*")
    .single();
  if (job.error) throw job.error;
  const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
  await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
  return outcome;
}
const rows = async () =>
  (
    await db
      .from("cloud_subscriptions")
      .select("id, external_id, choice, is_selected")
      .eq("connection_id", connectionId)
  ).data!;
const decisions = async () =>
  Object.fromEntries((await rows()).map((r) => [r.external_id, `${r.choice}:${r.is_selected}`]));
const idOf = async (external: string) => (await rows()).find((r) => r.external_id === external)!.id;
const row = async () =>
  (await db.from("cloud_connections").select("*").eq("id", connectionId).single()).data!;
const resources = async () =>
  (
    await db.from("resources").select("name").eq("connection_id", connectionId).order("name")
  ).data!.map((r) => r.name);
const notices = async (user: TestUser) =>
  (
    await user.client
      .from("notifications")
      .select("title, body, link_path")
      .like("link_path", `%${connectionId}`)
      .order("created_at")
  ).data!;
const repo = (u: TestUser, organization = org) =>
  new LiveRepository(u.client as never, organization, u.id);
const choose = async (
  u: TestUser,
  shown: string[],
  monitored: string[],
  newSubscriptions: "ask" | "include" = "ask",
) =>
  repo(u).chooseSubscriptions({
    connectionId,
    ...(await seen(shown)),
    monitored: await Promise.all(monitored.map(idOf)),
    newSubscriptions,
  });
/** The stored choice of these subscriptions, as a member sees it now. */
const seen = async (shown: string[]) => ({
  seen: Object.fromEntries(
    (await rows())
      .filter((r) => shown.includes(r.external_id))
      .map((r) => [r.id, decisionOf({ choice: r.choice as "person", isSelected: r.is_selected })]),
  ),
  seenNewSubscriptions: (await row()).new_subscriptions as "ask" | "include",
});

describe("before the first choice", () => {
  it("a scheduled run reads only the list, says so and changes nothing else", async () => {
    const outcome = await run();
    expect(outcome.status).toBe("partial");
    expect(await decisions()).toEqual({ [first]: "waiting:false", [second]: "waiting:false" });
    // Nothing was asked about a subscription, and nothing is stored for one.
    expect(reader.graphCalls).toEqual([]);
    expect(reader.costWindows).toEqual([]);
    expect(reader.armListCalls).toEqual([]);
    expect(await resources()).toEqual([]);
    const c = await row();
    expect(c).toMatchObject({ status: "pending", capabilities: {}, last_successful_sync_at: null });
    expect(await notices(owner)).toEqual([
      expect.objectContaining({ title: "2 Azure subscriptions found and not monitored" }),
    ]);
    // A repeated run does not repeat the notice.
    await run();
    expect(await notices(owner)).toHaveLength(1);
    // Only those who can decide are told.
    expect(await notices(viewer)).toEqual([]);
    expect(await notices(engineer)).toEqual([]);
    expect(await notices(limited)).toEqual([]);
  }, 30_000);

  it("a person cannot start a synchronization yet, only look for subscriptions", async () => {
    await run("validate");
    await expect(repo(owner).requestSync(connectionId)).rejects.toThrow(
      /Choose which subscriptions to monitor first/,
    );
    await expect(repo(engineer).requestSync(connectionId, "full")).rejects.toThrow(/Choose/);
    await repo(engineer).requestSync(connectionId, "validate");
    const { data } = await db
      .from("sync_jobs")
      .select("kind")
      .eq("connection_id", connectionId)
      .eq("status", "queued");
    expect(data).toEqual([{ kind: "validate" }]);
  });
});

describe("the choice", () => {
  it("only the chosen subscription is asked about and stored", async () => {
    await run("validate");
    await choose(owner, [first, second], [first]);
    expect(await decisions()).toEqual({ [first]: "person:true", [second]: "person:false" });
    await repo(owner).requestSync(connectionId);
    await run();
    expect(await resources()).toEqual(["vm-first"]);
    expect(new Set(reader.graphCalls.flatMap(([, subs]) => subs))).toEqual(new Set([first]));
    expect(new Set(reader.costWindows.map(([s]) => s))).toEqual(new Set([first]));
    expect((await row()).last_successful_sync_at).not.toBeNull();
    // The decision was made, so the excluded one is not announced again.
    expect(await notices(owner)).toHaveLength(1);
  }, 30_000);

  it("excluding a subscription later keeps what was read from it", async () => {
    await run("validate");
    await choose(owner, [first, second], [first, second]);
    await run();
    expect(await resources()).toEqual(["vm-first", "vm-second"]);
    await choose(owner, [first, second], [first]);
    reader.graphCalls = [];
    await run();
    expect(await resources()).toEqual(["vm-first", "vm-second"]);
    expect(new Set(reader.graphCalls.flatMap(([, subs]) => subs))).toEqual(new Set([first]));
    const { data } = await db
      .from("resources")
      .select("deleted_at, missing_since")
      .eq("connection_id", connectionId)
      .eq("name", "vm-second")
      .single();
    expect(data).toEqual({ deleted_at: null, missing_since: null });
  }, 30_000);

  it("excluding all of them is a decision: nothing is read and nobody is asked again", async () => {
    await run("validate");
    await choose(owner, [first, second], []);
    await run();
    expect(reader.graphCalls.filter(([, subs]) => subs.length > 0)).toEqual([]);
    expect(await resources()).toEqual([]);
    expect(await notices(owner)).toHaveLength(1);
  }, 30_000);
});

describe("two members, and a run", () => {
  const stored = async () => (await rows()).map((r) => `${r.choice}:${r.is_selected}`).sort();

  it("a choice made on an older list is refused and changes nothing", async () => {
    await run("validate");
    const older = await seen([first, second]);
    const [f, s] = [await idOf(first), await idOf(second)];
    await choose(owner, [first, second], [second], "include");
    await expect(
      repo(owner).chooseSubscriptions({
        connectionId,
        ...older,
        monitored: [f, s],
        newSubscriptions: "ask",
      }),
    ).rejects.toMatchObject({ code: CHOICE_CHANGED });
    expect(await decisions()).toEqual({ [first]: "person:false", [second]: "person:true" });
    expect((await row()).new_subscriptions).toBe("include");
  });

  it("one of two at the same moment is refused, never merged", async () => {
    await run("validate");
    const older = await seen([first, second]);
    const [f, s] = [await idOf(first), await idOf(second)];
    const results = await Promise.allSettled(
      [[f], [s]].map((monitored) =>
        repo(owner).chooseSubscriptions({
          connectionId,
          ...older,
          monitored,
          newSubscriptions: "ask",
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await stored()).toEqual(["person:false", "person:true"]);
  });

  it("does not change while data is read; the list alone does not hold it back", async () => {
    await run("validate");
    const job = (kind: string) =>
      db
        .from("sync_jobs")
        .insert({
          organization_id: org,
          client_id: alpha,
          connection_id: connectionId,
          kind,
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("id")
        .single();
    const { data: list } = await job("validate");
    await choose(owner, [first, second], [first, second]);
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", list!.id);
    const { data: full } = await job("full");
    await expect(choose(owner, [first, second], [first])).rejects.toThrow(
      /synchronization of this connection is running/,
    );
    expect(await stored()).toEqual(["person:true", "person:true"]);
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", full!.id);
    await choose(owner, [first, second], [first]);
    expect(await stored()).toEqual(["person:false", "person:true"]);
  });

  async function queued() {
    await run("validate");
    await choose(owner, [first, second], [first, second]);
    await repo(owner).requestSync(connectionId);
  }
  /** Whether a worker that takes everything in the queue now gets a job of this connection. */
  async function claimable() {
    const taken = new Set<string>();
    const undo = new Error("undo");
    await sql
      .begin(async (tx) => {
        for (let n = 0; n < 500; n++) {
          const [job] = await tx<{ connection_id: string }[]>`
            select connection_id from public.claim_sync_job('between', ${WORKER_CONTRACT})`;
          if (!job) break;
          taken.add(job.connection_id);
        }
        throw undo;
      })
      .catch((e: unknown) => {
        if (e !== undo) throw e;
      });
    return taken.has(connectionId);
  }

  it("a job that a worker is taking at this moment refuses the choice, without waiting", async () => {
    await queued();
    await sql.begin(async (tx) => {
      // The claim, not committed yet.
      await tx`update public.sync_jobs set status = 'running', attempts = 1, locked_by = 'w',
                 locked_at = now(), heartbeat_at = now()
               where connection_id = ${connectionId} and status = 'queued'`;
      await expect(choose(owner, [first, second], [first])).rejects.toThrow(
        /synchronization of this connection is running/,
      );
    });
    expect(await stored()).toEqual(["person:true", "person:true"]);
  });

  it("while a choice is being stored, no worker takes the job and none is added", async () => {
    await queued();
    expect(await claimable()).toBe(true);
    // The member's own session, in a transaction that stays open.
    const token = (await owner.client.auth.getSession()).data.session!.access_token;
    const claims = Buffer.from(token.split(".")[1]!, "base64url").toString();
    const [f, s] = [await idOf(first), await idOf(second)];
    let added: PromiseLike<unknown> | undefined;
    await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${claims}, true)`;
      await tx`set local role authenticated`;
      await tx`select public.choose_subscriptions(${connectionId},
        ${tx.json({ [f]: "monitored", [s]: "monitored" })}, 'ask', ${[f]}::uuid[], 'ask')`;
      expect(await claimable()).toBe(false);
      added = db
        .from("sync_jobs")
        .insert({
          organization_id: org,
          client_id: alpha,
          connection_id: connectionId,
          kind: "costs",
          trigger: "manual",
        })
        .then((r) => r.error);
      expect(await Promise.race([added, new Promise((r) => setTimeout(r, 500, "waits"))])).toBe(
        "waits",
      );
    });
    expect(await added).toBeNull();
    expect(await claimable()).toBe(true);
    expect(await stored()).toEqual(["person:false", "person:true"]);
  });
});

describe("found later", () => {
  let third: string;
  /** The connection is read with its first subscription; then Azure returns one more. */
  async function later(policy: "ask" | "include") {
    third = randomUUID();
    reader.extraSubscriptions = [];
    await run("validate");
    await choose(owner, [first], [first], policy);
    await run();
    reader.extraSubscriptions = [third];
    const other = vm("vm-third");
    reader.graph.push({
      ...other,
      id: other.id.replace(first, third),
      subscriptionId: third,
    });
    reader.graphCalls = [];
  }

  it("ask: it waits, is announced once, and the others are read as before", async () => {
    await later("ask");
    const before = await row();
    await run();
    expect(await decisions()).toEqual({ [first]: "person:true", [third]: "waiting:false" });
    expect(await resources()).toEqual(["vm-first"]);
    expect(new Set(reader.graphCalls.flatMap(([, subs]) => subs))).toEqual(new Set([first]));
    const c = await row();
    expect(c.status).toBe(before.status);
    expect(Date.parse(c.last_successful_sync_at!)).toBeGreaterThan(
      Date.parse(before.last_successful_sync_at!),
    );
    await run();
    const told = (await notices(owner)).map((n) => n.title);
    expect(told.filter((t) => t === "1 Azure subscription found and not monitored")).toHaveLength(
      2,
    );
    // Then somebody includes it.
    await choose(owner, [first, third], [first, third]);
    await run();
    expect(await resources()).toEqual(["vm-first", "vm-third"]);
  }, 60_000);

  it("include: it is read in the same run, marked as added automatically and announced", async () => {
    await later("include");
    await run();
    expect(await decisions()).toEqual({ [first]: "person:true", [third]: "automatic:true" });
    expect(await resources()).toEqual(["vm-first", "vm-third"]);
    expect((await notices(owner)).map((n) => n.title)).toContain(
      "1 Azure subscription added to monitoring",
    );
    await run();
    expect(
      (await notices(owner)).filter((n) => n.title.includes("added to monitoring")),
    ).toHaveLength(1);
  }, 60_000);

  it("looking at the list alone changes no state, capability or time of the data", async () => {
    await later("ask");
    const before = await row();
    expect((await run("validate", "manual")).status).toBe("succeeded");
    expect(await decisions()).toMatchObject({ [third]: "waiting:false" });
    expect(reader.graphCalls).toEqual([]);
    const { last_validated_at: _v, updated_at: _u, ...after } = await row();
    const { last_validated_at: _w, updated_at: _x, ...was } = before;
    expect(after).toEqual(was);
  }, 60_000);

  it("a subscription stored while somebody chooses is not decided unseen", async () => {
    await later("ask");
    const shown = await repo(owner).listSubscriptions(alpha);
    const mine = shown.filter((s) => s.connectionId === connectionId);
    expect(mine).toHaveLength(1);
    await run("validate");
    await repo(owner).chooseSubscriptions({
      connectionId,
      seen: Object.fromEntries(mine.map((s) => [s.id, decisionOf(s)])),
      seenNewSubscriptions: "ask",
      monitored: [],
      newSubscriptions: "ask",
    });
    expect(await decisions()).toEqual({ [first]: "person:false", [third]: "waiting:false" });
  }, 60_000);
});

describe("the tenant of a subscription", () => {
  const tenants = async () =>
    Object.fromEntries(
      (
        await db
          .from("cloud_subscriptions")
          .select("external_id, tenant_id")
          .eq("connection_id", connectionId)
      ).data!.map((s) => [s.external_id, s.tenant_id]),
    );

  it("is what Azure named with the last list, for rows stored before too", async () => {
    await db.from("cloud_subscriptions").insert({
      organization_id: org,
      client_id: alpha,
      connection_id: connectionId,
      provider: "azure",
      external_id: first,
      display_name: "Stored before",
    });
    expect(await tenants()).toEqual({ [first]: null });
    await run("validate");
    expect(await tenants()).toEqual({ [first]: TENANT, [second]: TENANT });
  });

  it("a subscription that moved is named as such and not read; its data and choice stay", async () => {
    await run("validate");
    await choose(owner, [first, second], [first, second]);
    await run();
    const elsewhere = randomUUID();
    const list = reader.listSubscriptions.bind(reader);
    reader.listSubscriptions = async () =>
      (await list()).map((s) => (s.subscriptionId === second ? { ...s, tenantId: elsewhere } : s));
    reader.graphCalls = [];
    await run();
    expect(await tenants()).toEqual({ [first]: TENANT, [second]: elsewhere });
    expect(await decisions()).toEqual({ [first]: "person:true", [second]: "person:true" });
    expect(new Set(reader.graphCalls.flatMap(([, subs]) => subs))).toEqual(new Set([first]));
    expect(await resources()).toEqual(["vm-first", "vm-second"]);
  }, 30_000);

  it("Azure does not have to name it; then it is unknown, not the connection's", async () => {
    reader.tenantId = null as never;
    await run("validate");
    expect(await tenants()).toEqual({ [first]: null, [second]: null });
  });
});

describe("two connections of one client that return the same subscription", () => {
  /** A second connection of the client that already monitors `first`. */
  async function already(client: string) {
    const { data: other } = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: client,
        provider: "azure",
        display_name: "Reads it already",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    const { data: held, error } = await db
      .from("cloud_subscriptions")
      .insert({
        organization_id: org,
        client_id: client,
        connection_id: other!.id,
        provider: "azure",
        external_id: first,
        display_name: "Sub",
        is_selected: true,
      })
      .select("id")
      .single();
    if (error) throw error;
    return held.id;
  }

  it("is not monitored twice: not automatically, and not by a choice", async () => {
    const held = await already(alpha);
    await db
      .from("cloud_connections")
      .update({ new_subscriptions: "include" })
      .eq("id", connectionId);
    await run();
    expect(await decisions()).toEqual({ [first]: "waiting:false", [second]: "automatic:true" });
    expect(await resources()).toEqual(["vm-second"]);
    await expect(choose(owner, [first, second], [first, second])).rejects.toThrow(
      /already read through the connection "Reads it already" of this client/,
    );
    // Excluded there and never read, it can be monitored here.
    await db.from("cloud_subscriptions").update({ is_selected: false }).eq("id", held);
    await choose(owner, [first, second], [first, second]);
    expect(await decisions()).toMatchObject({ [first]: "person:true" });
  }, 30_000);

  it("excluding it there is not enough once its data is stored: totals would hold it twice", async () => {
    await run("validate");
    await choose(owner, [first, second], [first, second]);
    await run();
    await choose(owner, [first, second], [second]);
    expect(await resources()).toEqual(["vm-first", "vm-second"]);
    // The same subscription on a new connection of the client.
    const { data: other } = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: alpha,
        provider: "azure",
        display_name: "Moved here",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
        new_subscriptions: "include",
      })
      .select("id")
      .single();
    const { data: copy } = await db
      .from("cloud_subscriptions")
      .insert({
        organization_id: org,
        client_id: alpha,
        connection_id: other!.id,
        provider: "azure",
        external_id: first,
        display_name: "Sub",
      })
      .select("id, choice, is_selected")
      .single();
    expect(copy).toMatchObject({ choice: "waiting", is_selected: false });
    await expect(
      repo(owner).chooseSubscriptions({
        connectionId: other!.id,
        seen: { [copy!.id]: "waiting" },
        seenNewSubscriptions: "include",
        monitored: [copy!.id],
        newSubscriptions: "ask",
      }),
    ).rejects.toThrow(/its data is still stored there/);
    // Where the data is, it can be monitored again.
    await choose(owner, [first, second], [first, second]);
    expect(await decisions()).toEqual({ [first]: "person:true", [second]: "person:true" });
  }, 60_000);

  it("another client is not affected and not named", async () => {
    await already(beta);
    await run("validate");
    await choose(owner, [first, second], [first]);
    expect(await decisions()).toEqual({ [first]: "person:true", [second]: "person:false" });
  });
});

describe("who may see and choose", () => {
  it("a viewer and an engineer see the list and cannot choose; others see nothing", async () => {
    await run("validate");
    for (const u of [viewer, engineer]) {
      const seen = (await repo(u).listSubscriptions(alpha)).filter(
        (s) => s.connectionId === connectionId,
      );
      expect(seen.map((s) => s.choice)).toEqual(["waiting", "waiting"]);
      await expect(choose(u, [first], [first])).rejects.toThrow();
    }
    // An administrator of another client, and the owner of another organization.
    for (const u of [limited, foreign]) {
      const { data } = await u.client
        .from("cloud_subscriptions")
        .select("id")
        .eq("connection_id", connectionId);
      expect(data).toEqual([]);
      await expect(choose(u, [first], [first], "include")).rejects.toThrow();
    }
    expect(await decisions()).toEqual({ [first]: "waiting:false", [second]: "waiting:false" });
    expect((await row()).new_subscriptions).toBe("ask");
  }, 30_000);

  it("nobody writes the list or the decision around the function", async () => {
    await run("validate");
    const id = await idOf(first);
    const { error: list } = await owner.client.rpc(
      "record_connection_subscriptions" as never,
      {
        p_connection_id: connectionId,
        p_actor: owner.id,
        p_subscriptions: [],
      } as never,
    );
    expect(list?.code).toBe("42501");
    const { error: policy } = await owner.client
      .from("cloud_connections")
      .update({ new_subscriptions: "include" })
      .eq("id", connectionId);
    expect(policy?.code).toBe("42501");
    const { error: choice } = await owner.client
      .from("cloud_subscriptions")
      .update({ choice: "person" })
      .eq("id", id);
    expect(choice?.code).toBe("42501");
    await viewer.client.from("cloud_subscriptions").update({ is_selected: true }).eq("id", id);
    expect(await decisions()).toMatchObject({ [first]: "waiting:false" });
  });

  it("a subscription of another client's connection cannot be slipped in", async () => {
    await run("validate");
    const { data: other } = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: beta,
        provider: "azure",
        display_name: "Choice of Beta",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    const { data: sub } = await db
      .from("cloud_subscriptions")
      .insert({
        organization_id: org,
        client_id: beta,
        connection_id: other!.id,
        provider: "azure",
        external_id: randomUUID(),
        display_name: "Of Beta",
      })
      .select("id")
      .single();
    await expect(
      repo(owner).chooseSubscriptions({
        connectionId,
        seen: { [sub!.id]: "waiting" },
        seenNewSubscriptions: "ask",
        monitored: [sub!.id],
        newSubscriptions: "ask",
      }),
    ).rejects.toThrow(/list of subscriptions has changed/);
    const { data } = await db
      .from("cloud_subscriptions")
      .select("choice, is_selected")
      .eq("id", sub!.id)
      .single();
    expect(data).toEqual({ choice: "waiting", is_selected: false });
  });
});
