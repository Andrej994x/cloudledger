import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import { IDENTITY_CAPABILITIES } from "@/lib/domain/directory";
import {
  application,
  federated,
  grant,
  group,
  MockGraph,
  ref,
  REQUIRED,
  servicePrincipal,
  user,
  type MockTenant,
} from "../graph/mock-graph";
import { graphStack, type GraphConn } from "./graph-stack";
import { addMember, createOrg, createTestUser, leaseClient, rawDb, type TestUser } from "./helpers";

/**
 * Owners, granted permissions, federated credentials, members and the change history, through the
 * production worker, reader and database against a synthetic Microsoft Graph. Nothing here is a
 * verification of the real service.
 */

const T1 = "e1000000-0000-4000-8000-000000000001";
const T2 = "e1000000-0000-4000-8000-000000000002";
const APP = "e1a00000-0000-4000-8000-000000000001";
const id = (n: number) => `e1b00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const GRAPH_API = "00000003-0000-0000-c000-000000000000";
/** RoleManagement.ReadWrite.Directory and User.Read.All, by Microsoft's ids. */
const HIGH = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
const LOW = "df021288-bdef-4463-88db-98f22de89214";

const sql = rawDb();
const graph = new MockGraph();
graph.pageSize = 50;
const { db, client, connect, limitedFactory, queue, work, read, cancelQueued, caps } = graphStack(
  sql,
  graph,
);

let owner: TestUser;
let viewer: TestUser;
let org: string;
let one: GraphConn;
let two: GraphConn;
let t1: MockTenant;

const people = (n: number, from = 100) =>
  Array.from({ length: n }, (_, i) => ref("user", id(from + i)));

const links = (c: GraphConn, relation: string) =>
  sql<
    { object_id: string; target_id: string | null; target_type: string | null; details: object }[]
  >`
    select object_id, target_id, target_type, details from public.directory_links
     where connection_id = ${c.id} and relation = ${relation} and missing_since is null
     order by object_id, link_key`;
const readsOf = async (c: GraphConn, relation: string) =>
  Object.fromEntries(
    (
      await sql<{ object_id: string; state: string; reason: string | null; links: number }[]>`
        select object_id, state, reason, links from public.directory_link_reads
         where connection_id = ${c.id} and relation = ${relation}`
    ).map((r) => [r.object_id, [r.state, r.reason, r.links]]),
  );
const changes = (c: GraphConn) =>
  sql<
    { area: string; action: string; object_id: string | null; details: Record<string, unknown> }[]
  >`
    select area, action, object_id, details from public.directory_changes
     where connection_id = ${c.id} order by detected_at, area, action, object_id`;
const notices = () =>
  sql<{ title: string; link: string; category: string }[]>`
    select title, link_path link, category from public.notifications
     where organization_id = ${org} and category = 'identity_alert' order by created_at, title`;

/** How many records each data set of a connection has, as its details ask for it. */
const numbers = (u: TestUser, inOrg: string, c: GraphConn) =>
  new LiveRepository(u.client, inOrg, u.id).directoryReadNumbers(c.id);

beforeAll(async () => {
  await sql`update public.sync_jobs set status = 'cancelled' where status = 'queued'`;
  [owner, viewer] = await Promise.all([
    createTestUser("relations-owner"),
    createTestUser("relations-viewer"),
  ]);
  org = await createOrg(owner, "Graph relations");
  await addMember(org, viewer, "viewer");
  const api = (n: number) =>
    servicePrincipal(id(n), GRAPH_API, "Microsoft Graph", {
      appOwnerOrganizationId: "f8cdef31-a31e-4b4a-93e4-5f571e91255a",
      appRoles: [
        { id: HIGH, value: "RoleManagement.ReadWrite.Directory", displayName: "Manage roles" },
        { id: LOW, value: "User.Read.All", displayName: "Read all users" },
        { id: id(990), value: "Never.Asked", displayName: "Not granted to anybody" },
      ],
      oauth2PermissionScopes: [
        { id: id(991), value: "User.Read", adminConsentDisplayName: "Sign in and read profile" },
      ],
    });
  t1 = graph.tenant(T1, {
    apps: { [APP]: { secret: "TEST_ONLY", permissions: [...REQUIRED] } },
    users: [user(id(100), "Mila Adams", "one.example"), user(id(101), "Omar Brown", "one.example")],
    groups: [
      group(id(10), "Operators", { members: [...people(2), ref("servicePrincipal", id(31))] }),
      group(id(11), "Large", { members: people(30) }),
      group(id(12), "Secret society", {
        groupTypes: ["Unified"],
        visibility: "HiddenMembership",
        members: people(3),
      }),
      group(id(13), "Nobody"),
    ],
    applications: [
      application(id(20), id(120), "Billing", {
        owners: people(2),
        federatedIdentityCredentials: [federated("f1", "deploy", "repo:org/app:ref:main")],
        requiredResourceAccess: [
          {
            resourceAppId: GRAPH_API,
            resourceAccess: [
              { id: LOW, type: "Role" },
              { id: id(991), type: "Scope" },
            ],
          },
        ],
      }),
      application(id(21), id(121), "Orphan"),
    ],
    servicePrincipals: [
      servicePrincipal(id(30), id(120), "Billing", {
        owners: people(1),
        appRoleAssignments: [grant(id(39), "Microsoft Graph", LOW)],
      }),
      servicePrincipal(id(31), id(131), "vm-one", {
        servicePrincipalType: "ManagedIdentity",
        alternativeNames: [
          "isExplicit=False",
          `/subscriptions/${id(1)}/resourcegroups/rg/providers/Microsoft.Compute/virtualMachines/vm-one`,
        ],
      }),
      api(39),
    ],
  });
  // The same object ids in another tenant, with other owners and members. Here the customer granted a
  // wider permission anyway, with which Microsoft answers for groups together with their members.
  graph.tenant(T2, {
    apps: { [APP]: { secret: "TEST_ONLY", permissions: [...REQUIRED, "GroupMember.Read.All"] } },
    users: [user(id(100), "Another Person", "two.example")],
    groups: [group(id(10), "Two group", { members: people(1, 500) })],
    applications: [application(id(20), id(220), "Two app", { owners: people(1, 500) })],
    servicePrincipals: [],
  });
  one = await connect(org, await client(org, "Client one"), T1, APP);
  two = await connect(org, await client(org, "Client two"), T2, APP);
}, 60_000);

afterAll(async () => {
  await db
    .from("sync_jobs")
    .update({ status: "cancelled" })
    .eq("organization_id", org)
    .eq("status", "queued");
  await sql.end();
});

describe("the first synchronization", () => {
  it("reads every source with GET requests and names each of them", async () => {
    const from = graph.calls.length;
    const res = await read(one);
    expect(res.outcome.status).toBe("succeeded");
    expect(Object.keys(res.outcome.capabilityResults).sort()).toEqual(
      [...IDENTITY_CAPABILITIES].sort(),
    );
    const calls = graph.calls.slice(from);
    expect(new Set(calls.map((c) => c.method))).toEqual(new Set(["GET"]));
    expect(calls.map((c) => c.status).every((s) => s === 200)).toBe(true);
    expect(calls.some((c) => /beta|oauth2PermissionGrants|transitive/.test(c.url))).toBe(false);
    const state = await caps(one);
    for (const cap of IDENTITY_CAPABILITIES.filter((c) => c !== "directory_group_members"))
      expect(state[cap]).toMatchObject({ status: "available" });
    expect((await read(two)).outcome.status).toBe("succeeded");
  });

  it("no request is sent that Microsoft refuses with the permissions of the application", async () => {
    const of = (c: GraphConn) =>
      graph.calls.filter((x) => x.tenant === c.tenant && /members/.test(x.source));
    // One request per group, and none for all of them together: that one is refused every time.
    expect(new Set(of(one).map((x) => `${x.source} ${x.status}`))).toEqual(
      new Set(["group.members 200"]),
    );
    expect(new Set(of(two).map((x) => `${x.source} ${x.status}`))).toEqual(
      new Set(["groups.members 200"]),
    );
    expect(graph.calls.filter((x) => x.status === 403)).toEqual([]);
  });

  it("group members with a limit are not a complete read, and the job succeeds all the same (D1)", async () => {
    const { directory_group_members: limited } = await caps(one);
    expect(limited).toEqual({
      status: "partial",
      checkedAt: expect.any(String) as string,
      limitedAt: limited!.checkedAt,
    });
    const { data: job } = await db
      .from("sync_jobs")
      .select("status, error_summary, capability_results")
      .eq("connection_id", one.id)
      .single();
    expect(job).toMatchObject({ status: "succeeded", error_summary: null });
    const said = JSON.stringify(
      (job!.capability_results as Record<string, unknown>).directory_group_members,
    );
    expect(said).toContain("Members can be missing");
    // Everybody who sees the connection can read it: no number of groups, and not whether one is hidden.
    expect(said.replace("50,000", "")).not.toMatch(/\d/);
    const { data: follow } = await db.from("sync_jobs").select("id").eq("connection_id", one.id);
    expect(follow).toHaveLength(1);

    const { directory_group_members: whole } = await caps(two);
    expect(whole).toEqual({
      status: "available",
      checkedAt: expect.any(String) as string,
      lastCompleteAt: whole!.checkedAt,
    });
  });

  it("creates a baseline: no change and no notice", async () => {
    expect(await changes(one)).toHaveLength(0);
    expect(await notices()).toHaveLength(0);
  });

  it("an application without an owner is known as such, one with owners keeps them", async () => {
    expect(await readsOf(one, "application_owner")).toEqual({
      [id(20)]: ["complete", null, 2],
      [id(21)]: ["complete", null, 0],
    });
    expect((await links(one, "service_principal_owner")).map((l) => l.object_id)).toEqual([id(30)]);
  });

  it("members keep what Microsoft cannot guarantee", async () => {
    expect(await readsOf(one, "group_member")).toEqual({
      // One of its three members is a service principal, which this list leaves out.
      [id(10)]: ["partial", "service_principals_not_listed", 2],
      [id(11)]: ["partial", "service_principals_not_listed", 30],
      // A Microsoft 365 group: only such a group can hide its members, and nothing said whether it does.
      [id(12)]: ["partial", "visibility_unknown", 0],
      [id(13)]: ["partial", "service_principals_not_listed", 0],
    });
    expect(await readsOf(two, "group_member")).toEqual({ [id(10)]: ["complete", null, 1] });
  });

  it("requested and granted permissions stay apart, with their published names", async () => {
    const requested = await links(one, "requested_permission");
    expect(requested.map((l) => l.object_id)).toEqual([id(20), id(20)]);
    const granted = await links(one, "granted_permission");
    expect(granted).toMatchObject([
      { object_id: id(30), target_id: id(39), details: { roleId: LOW } },
    ]);
    const names = await sql<{ kind: string; value: string }[]>`
      select kind, value from public.directory_api_permissions
       where connection_id = ${one.id} order by kind`;
    expect(names).toEqual([
      { kind: "role", value: "User.Read.All" },
      { kind: "scope", value: "User.Read" },
    ]);
  });

  it("the same object id in another tenant has its own owners and members", async () => {
    expect((await links(two, "application_owner")).map((l) => l.target_id)).toEqual([id(500)]);
    expect((await links(two, "group_member")).map((l) => l.target_id)).toEqual([id(500)]);
    expect((await links(one, "application_owner")).map((l) => l.target_id)).toEqual([
      id(100),
      id(101),
    ]);
  });

  it("a member without the permission for identity data reads none of it", async () => {
    for (const table of [
      "directory_links",
      "directory_link_reads",
      "directory_api_permissions",
      "directory_changes",
      "directory_read_results",
    ] as const) {
      const { data, error } = await viewer.client.from(table).select("*").limit(1);
      expect([table, error, data]).toEqual([table, null, []]);
      expect((await owner.client.from(table).insert({} as never)).error).not.toBeNull();
    }
    const { data } = await owner.client.from("directory_links").select("id").limit(1);
    expect(data).toHaveLength(1);
  });

  it("the details of a connection get the stored number of every data set, by role and organization", async () => {
    const [a, b] = [await numbers(owner, org, one), await numbers(owner, org, two)];
    expect(Object.keys(a).sort()).toEqual([...IDENTITY_CAPABILITIES].sort());
    const returned = (n: typeof a) =>
      Object.fromEntries(Object.entries(n).map(([k, x]) => [k, x.returned]));
    const stored = async (c: GraphConn) =>
      Object.fromEntries(
        (
          await sql<{ k: string; n: number }[]>`
            select capability k, returned n from public.directory_read_results
             where connection_id = ${c.id} and returned is not null`
        ).map((r) => [r.k, r.n]),
      );
    expect(returned(a)).toEqual(await stored(one));
    expect(returned(b)).toEqual(await stored(two));
    expect(a.directory_groups!.returned).toBe(4);
    expect(a.directory_group_members!.returned).toBe((await links(one, "group_member")).length);
    // Zero is a number of its own, and only the members of the first tenant have a limit.
    expect(b.directory_service_principals).toMatchObject({ returned: 0, incomplete: false });
    expect(a.directory_group_members!.incomplete).toBe(true);
    expect(b.directory_group_members!.incomplete).toBe(false);

    expect(await numbers(viewer, org, one)).toEqual({});
    const stranger = await createTestUser("relations-stranger");
    const other = await createOrg(stranger, "Another organization");
    expect(await numbers(stranger, other, one)).toEqual({});
    expect(await numbers(stranger, org, one)).toEqual({});
  });
});

describe("later synchronizations", () => {
  it("nothing changed: no entry, no notice, no second row", async () => {
    const before =
      await sql`select count(*)::int n from public.directory_links where connection_id = ${one.id}`;
    await read(one);
    await read(one);
    expect(await changes(one)).toHaveLength(0);
    expect(
      await sql`select count(*)::int n from public.directory_links where connection_id = ${one.id}`,
    ).toEqual(before);
  });

  it("each change is recorded once and the important ones are announced once", async () => {
    const [billing] = t1.applications;
    const [sp] = t1.servicePrincipals;
    const [operators] = t1.groups;
    billing!.owners = [];
    billing!.federatedIdentityCredentials = [
      federated("f1", "deploy", "repo:org/app:ref:main"),
      federated("f2", "test", "repo:org/app:pull_request"),
    ];
    sp!.appRoleAssignments = [
      grant(id(39), "Microsoft Graph", LOW),
      grant(id(39), "Microsoft Graph", HIGH),
    ];
    operators!.members = [ref("user", id(100)), ref("user", id(102))];
    await read(one);
    const seen = await changes(one);
    expect(seen.map((c) => [c.area, c.action, c.object_id])).toEqual([
      ["federated_credential", "added", id(20)],
      ["granted_permission", "added", id(30)],
      ["member", "changed", id(10)],
      ["owner", "removed", id(20)],
      ["owner", "removed", id(20)],
    ]);
    expect(seen[1]!.details).toMatchObject({
      permission: "RoleManagement.ReadWrite.Directory",
      api: "Microsoft Graph",
    });
    expect(seen[2]!.details).toMatchObject({ added: 1, removed: 1, left: 2 });
    // No name or address of a person is kept in the history.
    expect(JSON.stringify(seen)).not.toMatch(/Mila|Omar|example/);
    const told = await notices();
    expect(told).toHaveLength(2);
    expect(told.every((n) => n.link.includes(one.id))).toBe(true);
    await read(one);
    expect(await changes(one)).toHaveLength(5);
    expect(await notices()).toHaveLength(2);
  });

  it("a member missing from a paged list is gone only after the second complete read", async () => {
    const large = t1.groups[1]!;
    const all = large.members as unknown[];
    large.members = all.slice(1);
    const count = async () =>
      (await links(one, "group_member")).filter((l) => l.object_id === id(11)).length;
    const pageSize = graph.pageSize;
    graph.pageSize = 10;
    await read(one);
    expect((await changes(one)).filter((c) => c.object_id === id(11))).toHaveLength(0);
    // It came back: it had only moved between two pages.
    large.members = all;
    await read(one);
    expect(await count()).toBe(30);
    large.members = all.slice(1);
    await read(one);
    await read(one);
    graph.pageSize = pageSize;
    expect(await count()).toBe(29);
    expect((await changes(one)).filter((c) => c.object_id === id(11))).toMatchObject([
      { area: "member", details: { added: 0, removed: 1 } },
    ]);
  });
});

describe("a source that fails", () => {
  it("leaves the lists, the connection and the other sources as read", async () => {
    const before = await caps(one);
    const known = await numbers(owner, org, one);
    graph.fault(T1, "group.members", { status: 503, code: "serviceNotAvailable" });
    const res = await read(one);
    graph.fault(T1, "group.members", null);
    expect(res.outcome.status).toBe("partial");
    expect(res.outcome.errorSummary).toBe("Not read: group members");
    // The number of the earlier read stays, and says which synchronization it belongs to.
    const after = await numbers(owner, org, one);
    expect(after.directory_groups!.jobId).toBe(res.jobId);
    expect(after.directory_group_members).toMatchObject({
      returned: known.directory_group_members!.returned,
      jobId: known.directory_group_members!.jobId,
    });
    const state = await caps(one);
    expect(state.directory_group_members).toMatchObject({
      status: "error",
      limitedAt: before.directory_group_members!.limitedAt,
    });
    expect(state.directory_group_members!.lastCompleteAt).toBeUndefined();
    expect(state.directory_groups!.status).toBe("available");
    expect(state.directory_application_owners!.lastCompleteAt).not.toBe(
      before.directory_application_owners!.lastCompleteAt,
    );
    const { data: c } = await db.from("cloud_connections").select("*").eq("id", one.id).single();
    expect(c).toMatchObject({ status: "active", status_message: null });
    expect((await links(one, "group_member")).length).toBeGreaterThan(20);
    const [parts] = await sql<{ n: number }[]>`
      select count(*)::int n from private.sync_snapshot_rows where job_id = ${res.jobId}`;
    expect(parts!.n).toBe(0);
    // The follow-up reads only this source.
    const { data: retry } = await db
      .from("sync_jobs")
      .select("id, retry_capabilities")
      .eq("follow_up_of", res.jobId)
      .single();
    expect(retry!.retry_capabilities).toEqual(["directory_group_members"]);
    await db
      .from("sync_jobs")
      .update({ run_after: "2000-01-01T00:00:00Z", priority: 0 })
      .eq("id", retry!.id);
    const from = graph.calls.length;
    expect((await work(retry!.id)).outcome.status).toBe("succeeded");
    expect([...new Set(graph.calls.slice(from).map((x) => x.source))].sort()).toEqual([
      "group.members",
      "permissions",
    ]);
  });

  it("refused for good: named as a missing permission, without a retry", async () => {
    const denied = { status: 403, code: "Authorization_RequestDenied" };
    graph.fault(T1, "group.members", denied);
    const res = await read(one);
    graph.fault(T1, "group.members", null);
    expect(res.outcome.status).toBe("partial");
    expect((await caps(one)).directory_group_members).toMatchObject({
      status: "missing_permission",
    });
    const { data } = await db.from("sync_jobs").select("id").eq("follow_up_of", res.jobId);
    expect(data).toEqual([]);
    expect((await read(one)).outcome.status).toBe("succeeded");
  });

  it("one object without an answer: the others count, and it keeps its earlier owners", async () => {
    const owners = people(2);
    t1.applications[0]!.owners = [...owners, ...people(20, 300)];
    await read(one);
    graph.objectFaults.set(id(20), { status: 503, code: "serviceNotAvailable" });
    const res = await read(one);
    graph.objectFaults.clear();
    await cancelQueued(one);
    expect(res.outcome.capabilityResults.directory_application_owners).toMatchObject({
      status: "partial",
      // Without a number: a member without identity.view can read it (C-16).
      message: "Microsoft Graph gave no answer for some objects",
    });
    expect((await readsOf(one, "application_owner"))[id(20)]).toEqual(["not_read", "failed", 22]);
    expect(
      (await changes(one)).filter((c) => c.area === "owner" && c.action === "removed"),
    ).toHaveLength(2);
    t1.applications[0]!.owners = owners;
    await read(one);
    await cancelQueued(one);
  });

  it("the answer to storing them gets lost: what the database holds decides", async () => {
    let lost = 0;
    const lease: typeof leaseClient = (token) =>
      leaseClient(token, async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (
          url.includes("sync_commit_directory_links") &&
          String(init?.body).includes("group_member")
        ) {
          lost++;
          await fetch(input, init);
          throw new TypeError("fetch failed");
        }
        return fetch(input, init);
      });
    const res = await work(await queue(one), undefined, lease);
    expect(lost).toBe(1);
    expect(res.outcome.status).toBe("succeeded");
    const { directory_group_members: state } = await caps(one);
    // Also then it is not called a complete read.
    expect(state).toMatchObject({ status: "partial" });
    expect(state!.message).toBeUndefined();
    expect(state!.limitedAt).toBe(state!.checkedAt);
    expect(state!.lastCompleteAt).toBeUndefined();
  });

  it("a job another worker took over in between stores none of what follows", async () => {
    const before = await caps(one);
    const jobId = await queue(one);
    t1.groups[3]!.members = people(1);
    const fetchNow = graph.fetch;
    let taken = false;
    Object.assign(graph, {
      fetch: (async (input, init) => {
        if (String(input).includes("members") && !taken) {
          taken = true;
          await sql`update public.sync_jobs
                       set claim_generation = claim_generation + 1, locked_by = 'another-worker'
                     where id = ${jobId}`;
        }
        return fetchNow(input, init);
      }) as typeof fetch,
    });
    await work(jobId);
    Object.assign(graph, { fetch: fetchNow });
    t1.groups[3]!.members = [];
    expect(taken).toBe(true);
    const after = await caps(one);
    expect(after.directory_group_members).toEqual(before.directory_group_members);
    expect((await readsOf(one, "group_member"))[id(13)]).toEqual([
      "partial",
      "service_principals_not_listed",
      0,
    ]);
    await sql`update public.sync_jobs set status = 'cancelled' where id = ${jobId}`;
  });
});

describe("limits of one run", () => {
  it("a group that was deleted is not asked for, and the read stays whole", async () => {
    const [deleted] = t1.groups.splice(3, 1);
    const from = graph.calls.length;
    expect((await read(one)).outcome.status).toBe("succeeded");
    expect(graph.calls.slice(from).filter((x) => x.status !== 200)).toEqual([]);
    expect((await caps(one)).directory_group_members!.message).toBeUndefined();
    t1.groups.push(deleted!);
    await read(one);
  });

  it("a group above the largest list that is collected makes the whole incomplete", async () => {
    // 25 stands for the 50,000 of the product; the directory that is otherwise complete is used.
    const t2 = graph.tenants.get(T2)!;
    t2.groups.push(group(id(14), "Everybody", { members: people(30, 600) }));
    const res = await read(
      two,
      limitedFactory({ single: 100, perObject: 25, total: 1_000, parallel: 2 }),
    );
    expect(res.outcome.status).toBe("succeeded");
    expect((await readsOf(two, "group_member"))[id(14)]).toEqual(["not_read", "too_many", 0]);
    const { directory_group_members: state } = await caps(two);
    expect(state).toMatchObject({ status: "partial" });
    expect(state!.limitedAt).toBe(state!.checkedAt);
    // The earlier read, without that group, was complete and keeps its own date.
    expect(Date.parse(state!.lastCompleteAt!)).toBeLessThan(Date.parse(state!.checkedAt!));
    // With the group gone for two reads, nothing holds the directory back any more.
    t2.groups.pop();
    await read(two);
    await read(two);
    const { directory_group_members: after } = await caps(two);
    expect(after).toMatchObject({ status: "available" });
    expect(after!.limitedAt).toBeUndefined();
  });

  it("objects that wait are read by the next runs, the longest waiting first", async () => {
    t1.applications.push(
      ...Array.from({ length: 5 }, (_, i) => application(id(700 + i), id(800 + i), `Many ${i}`)),
    );
    const factory = limitedFactory({ single: 3, perObject: 100, total: 1_000, parallel: 2 });
    const first = await read(one, factory);
    expect(first.outcome.capabilityResults.directory_application_owners).toMatchObject({
      status: "partial",
    });
    // One read alone per run is not enough for six; two more runs reach every one of them.
    await read(one, factory);
    await read(one, factory);
    const reads = await sql<{ object_id: string; read_at: Date | null }[]>`
      select object_id, read_at from public.directory_link_reads
       where connection_id = ${one.id} and relation = 'application_owner'`;
    expect(reads.filter((r) => r.read_at === null)).toEqual([]);
    expect(reads.length).toBe(7);
  });
});
