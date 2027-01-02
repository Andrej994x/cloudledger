import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countExpiredApplications } from "@/lib/data/expired-applications";
import { LiveRepository } from "@/lib/data/live-repository";
import {
  application,
  federated,
  grant,
  group,
  MockGraph,
  ref,
  REQUIRED,
  secret,
  servicePrincipal,
  user,
  type MockTenant,
  type Row,
} from "../graph/mock-graph";
import { graphStack, type GraphConn } from "./graph-stack";
import { createOrg, createTestUser, leaseClient, rawDb, type TestUser } from "./helpers";

/**
 * How the identity expansion behaves with large directories: requests to Microsoft, calls to the
 * database, time and memory of the worker, and the time of every reading function with the reader's
 * own rights. Synthetic data on the disposable stack of this computer; the times say something
 * about the shape of the work, not about a hosted environment. Too slow for every run:
 *
 *   GRAPH_SCALE=1 node scripts/test-stack.mjs run npx vitest run --project integration \
 *     tests/integration/graph-scale.test.ts
 */
const ENABLED = process.env.GRAPH_SCALE === "1";
const GRAPH_API = "00000003-0000-0000-c000-000000000000";
const MICROSOFT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";
const HIGH = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
const LOW = "df021288-bdef-4463-88db-98f22de89214";
const APP = "e2a00000-0000-4000-8000-000000000001";
/** What a hosted project allows one statement of a signed-in user by default. */
const STATEMENT_LIMIT_MS = 8_000;

const evidence: Record<string, unknown> = {};
const hex = (n: number) => n.toString(16).padStart(12, "0");
/** Ids by kind; the same in every tenant, as object ids are only unique within one. */
const id = (kind: number, n: number) => `e2b0000${kind}-0000-4000-8000-${hex(n)}`;
const range = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

interface Size {
  users: number;
  groups: number;
  /** Groups with 5,000 direct members, and with 100; the others have 10. */
  large: number;
  medium: number;
  registrations: number;
  enterprise: number;
}

function directory(
  s: Size,
): Pick<MockTenant, "users" | "groups" | "applications" | "servicePrincipals"> {
  const member = (i: number) => ref("user", id(1, i % s.users));
  const api = servicePrincipal(id(4, 0), GRAPH_API, "Microsoft Graph", {
    appOwnerOrganizationId: MICROSOFT,
    appRoles: [
      { id: HIGH, value: "RoleManagement.ReadWrite.Directory", displayName: "Manage roles" },
      { id: LOW, value: "User.Read.All", displayName: "Read all users" },
    ],
    oauth2PermissionScopes: [],
  });
  return {
    users: range(s.users, (i) => user(id(1, i), `Person${i} Example${i % 977}`, "scale.example")),
    groups: range(s.groups, (i) =>
      group(id(2, i), `Group ${i}`, {
        members: range(
          i < s.large ? Math.min(5_000, s.users) : i < s.large + s.medium ? 100 : 10,
          (m) => member(i * 31 + m),
        ),
      }),
    ),
    applications: range(s.registrations, (i) =>
      application(id(3, i), id(5, i), `Application ${i}`, {
        owners: i % 5 === 0 ? [] : [member(i), member(i + 1)],
        passwordCredentials: range(3, (k) =>
          secret(id(6, i * 3 + k), day(((i * 7 + k * 120) % 700) - 90)),
        ),
        requiredResourceAccess: [
          { resourceAppId: GRAPH_API, resourceAccess: [{ id: LOW, type: "Role" }] },
        ],
        federatedIdentityCredentials:
          i % 10 === 0 ? [federated(id(7, i), "deploy", `repo:org/app${i}:ref:main`)] : [],
      }),
    ),
    servicePrincipals: [
      api,
      ...range(s.enterprise - 1, (i) =>
        servicePrincipal(
          id(4, i + 1),
          i < s.registrations ? id(5, i) : id(8, i),
          `Application ${i}`,
          {
            appOwnerOrganizationId: i % 3 === 0 ? MICROSOFT : null,
            owners: i % 4 === 0 ? [member(i)] : [],
            appRoleAssignments: [
              grant(id(4, 0), "Microsoft Graph", LOW),
              ...(i % 100 === 0 ? [grant(id(4, 0), "Microsoft Graph", HIGH)] : []),
            ],
          },
        ),
      ),
    ],
  };
}

describe.skipIf(!ENABLED)("identity expansion at scale (synthetic)", () => {
  const sql = rawDb();
  const graph = new MockGraph();
  graph.pageSize = null;
  const stack = graphStack(sql, graph);
  let owner: TestUser;
  let org: string;

  beforeAll(async () => {
    owner = await createTestUser("scale-owner");
    org = await createOrg(owner, "Graph scale");
  });
  afterAll(async () => {
    writeFileSync(
      process.env.GRAPH_SCALE_OUT ?? "graph-scale.json",
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
    await sql.end();
  });

  /** One synchronization through the production worker, with what it cost. */
  async function measured(name: string, c: GraphConn) {
    graph.calls.length = 0;
    let database = 0;
    const counting: typeof fetch = (input, init) => {
      database++;
      return fetch(input, init);
    };
    const job = await stack.queue(c);
    global.gc?.();
    const before = process.memoryUsage().rss;
    let peak = before;
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50);
    const started = performance.now();
    await stack.work(job, stack.readerFactory, ((token: string) =>
      leaseClient(token, counting)) as typeof leaseClient);
    const seconds = (performance.now() - started) / 1000;
    clearInterval(timer);
    const [row] = await sql<
      { status: string }[]
    >`select status from public.sync_jobs where id = ${job}`;
    const bySource: Record<string, number> = {};
    for (const x of graph.calls) bySource[x.source] = (bySource[x.source] ?? 0) + 1;
    const out = {
      status: row!.status,
      seconds: Math.round(seconds * 10) / 10,
      graphRequests: graph.calls.length,
      graphBySource: bySource,
      databaseCalls: database,
      memoryAddedMb: Math.round((peak - before) / 1_048_576),
    };
    evidence[name] = out;
    return out;
  }

  /** Every reading function once, as the signed-in member; the slowest answer counts. */
  async function reads(name: string, c: GraphConn) {
    const rpc = owner.client.rpc.bind(owner.client) as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
    const search = (type: string, filter: string, query = "", offset = 0) =>
      rpc("directory_search", {
        p_connection: c.id,
        p_type: type,
        p_query: query,
        p_filter: filter,
        p_limit: 50,
        p_offset: offset,
      });
    const cases: Record<
      string,
      () => PromiseLike<{ data: unknown; error: { message: string } | null }>
    > = {
      summary: () => rpc("directory_summary", { p_org: org }),
      "users, first page": () => search("user", "returned"),
      "users, last page": () => search("user", "returned", "", 9_950),
      "users, by text": () => search("user", "returned", "person77"),
      "applications, no owner": () => search("application", "no_owner"),
      "applications, expired": () => search("application", "expired"),
      "enterprise, high impact": () => search("service_principal", "high_impact"),
      "applications, federated": () => search("application", "federated"),
      "applications, no valid credential": () => search("application", "no_valid_credential"),
      "enterprise, owners unknown": () => search("service_principal", "owners_unknown"),
      "enterprise, of another tenant": () => search("service_principal", "origin_external"),
      "groups, members incomplete": () => search("group", "members_incomplete"),
      checks: () => rpc("directory_checks", { p_org: org }),
      "finding: no owner": () => rpc("directory_findings", { p_org: org, p_check: "no_owner" }),
      "finding: high impact": () =>
        rpc("directory_findings", { p_org: org, p_check: "high_impact" }),
      "finding: expired": () => rpc("directory_findings", { p_org: org, p_check: "expired" }),
      alerts: () => rpc("directory_credential_alerts", { p_org: org }),
      "expired, any age": () => rpc("directory_expired_applications", { p_org: org }),
      changes: () => rpc("directory_change_list", { p_org: org }),
      "changes, by text": () => rpc("directory_change_list", { p_org: org, p_query: "group 1" }),
      "application search": () =>
        rpc("directory_application_search", { p_org: org, p_query: "application 4" }),
      "members of the largest group": () =>
        rpc("directory_relations", {
          p_connection: c.id,
          p_relation: "group_member",
          p_object_id: id(2, 0),
        }),
      "groups of a user": () =>
        rpc("directory_relations", {
          p_connection: c.id,
          p_relation: "group_member",
          p_target_id: id(1, 40),
        }),
    };
    const times: Record<string, number> = {};
    for (const [label, run] of Object.entries(cases)) {
      let slowest = 0;
      for (let i = 0; i < 3; i++) {
        const at = performance.now();
        const { error } = await run();
        // A statement that is cancelled is the slowest answer there is.
        if (error && !/statement timeout/.test(error.message))
          throw new Error(`${name}, ${label}: ${error.message}`);
        slowest = Math.max(slowest, error ? Number.POSITIVE_INFINITY : performance.now() - at);
        if (error) break;
      }
      times[label] = Number.isFinite(slowest) ? Math.round(slowest) : 999_999;
    }
    evidence[`${name}: reading (ms)`] = times;
    return times;
  }

  const tenant = (t: string, s: Size) =>
    graph.tenant(t, {
      apps: { [APP]: { secret: "TEST_ONLY", permissions: [...REQUIRED] } },
      ...directory(s),
    });

  it("10,000 users, 1,000 groups, 1,000 registrations and 5,000 enterprise applications", async () => {
    const t = "e2000000-0000-4000-8000-000000000001";
    const data = tenant(t, {
      users: 10_000,
      groups: 1_000,
      large: 10,
      medium: 100,
      registrations: 1_000,
      enterprise: 5_000,
    });
    const c = await stack.connect(org, await stack.client(org, "Scale one"), t, APP);
    expect((await measured("17,000 objects, first read", c)).status).toBe("succeeded");
    expect((await measured("17,000 objects, unchanged", c)).status).toBe("succeeded");
    const [none] = await sql<{ n: number }[]>`
      select count(*)::int n from public.directory_changes where connection_id = ${c.id}`;
    expect(none!.n).toBe(0);
    // What a busy week could change.
    data.users.splice(0, 100);
    data.users.push(
      ...range(100, (i) => user(id(1, 200_000 + i), `New${i} Person`, "scale.example")),
    );
    for (const g of data.groups.slice(0, 200)) (g.members as Row[]).splice(0, 3);
    for (const a of data.applications.slice(0, 50)) a.owners = [];
    expect((await measured("17,000 objects, changed", c)).status).toBe("succeeded");
    expect((await measured("17,000 objects, second read without the removed", c)).status).toBe(
      "succeeded",
    );
    const kinds = await sql<{ area: string; action: string; n: number }[]>`
      select area, action, count(*)::int n from public.directory_changes
       where connection_id = ${c.id} group by 1, 2 order by 1, 2`;
    evidence["17,000 objects: history"] = kinds.map((k) => ({ ...k }));
    const slow = Object.entries(await reads("17,000 objects", c)).filter(
      ([, ms]) => ms > STATEMENT_LIMIT_MS,
    );
    expect(slow).toEqual([]);
  }, 900_000);

  it("100,000 objects", async () => {
    const t = "e2000000-0000-4000-8000-000000000002";
    tenant(t, {
      users: 90_000,
      groups: 5_000,
      large: 5,
      medium: 200,
      registrations: 1_000,
      enterprise: 4_000,
    });
    const c = await stack.connect(org, await stack.client(org, "Scale two"), t, APP);
    expect((await measured("100,000 objects, first read", c)).status).toBe("succeeded");
    expect((await measured("100,000 objects, unchanged", c)).status).toBe("succeeded");
    const slow = Object.entries(await reads("100,000 objects", c)).filter(
      ([, ms]) => ms > STATEMENT_LIMIT_MS,
    );
    expect(slow).toEqual([]);
  }, 1_800_000);

  it("100 directories of one organization: lists, warnings and reports", async () => {
    const small: Size = {
      users: 40,
      groups: 5,
      large: 0,
      medium: 0,
      registrations: 12,
      enterprise: 20,
    };
    const many = await createOrg(owner, "Graph many");
    const started = performance.now();
    for (let i = 0; i < 100; i++) {
      const t = `e2000000-0000-4000-9000-${hex(i)}`;
      tenant(t, small);
      const c = await stack.connect(many, await stack.client(many, `Client ${i}`), t, APP);
      await stack.read(c);
    }
    evidence["100 directories, synchronized one after the other (s)"] = Math.round(
      (performance.now() - started) / 1000,
    );
    let calls = 0;
    const db = owner.client as unknown as { rest?: { fetch?: typeof fetch } };
    const original = db.rest?.fetch;
    if (db.rest && original)
      db.rest.fetch = ((...a: Parameters<typeof fetch>) => (
        calls++,
        original(...a)
      )) as typeof fetch;
    const repo = new LiveRepository(owner.client, many, owner.id);
    const page = async (name: string, run: () => Promise<unknown>) => {
      calls = 0;
      const at = performance.now();
      await run();
      evidence[`100 directories: ${name}`] = { ms: Math.round(performance.now() - at), calls };
      return calls;
    };
    const fixed = [
      await page("connections page", () =>
        Promise.all([
          repo.listGraphConnections(),
          repo.directoryCounts(),
          repo.listCredentialAlerts(),
        ]),
      ),
      await page("security checks", () => repo.directoryChecks()),
      await page("action center", () => repo.listCredentialAlerts()),
      await page("changes", () => repo.listDirectoryChanges({})),
      await page("search", () => repo.searchApplications("application 1")),
      await page("expired credentials of any age (Action Center, reports)", async () =>
        countExpiredApplications(repo, await repo.listGraphConnections()),
      ),
    ];
    // Lists for the whole organization do not ask once per directory.
    expect(Math.max(...fixed)).toBeLessThanOrEqual(6);
    if (db.rest && original) db.rest.fetch = original;
  }, 900_000);

  it("one small directory beside all the others: only its own rows are read (U-03)", async () => {
    const other = await createTestUser("scale-other");
    const small = await createOrg(other, "Graph small");
    const t = "e2000000-0000-4000-a000-000000000001";
    tenant(t, { users: 40, groups: 5, large: 0, medium: 0, registrations: 12, enterprise: 20 });
    await stack.read(await stack.connect(small, await stack.client(small, "Small"), t, APP));
    const times: Record<string, number> = {};
    for (const f of [
      "directory_credential_alerts",
      "directory_expired_applications",
      "directory_checks",
      "directory_summary",
      "directory_change_list",
    ] as const) {
      let slowest = 0;
      for (let i = 0; i < 3; i++) {
        const at = performance.now();
        const { data, error } = await other.client.rpc(f, { p_org: small });
        expect(error, f).toBeNull();
        expect(data, f).not.toBeNull();
        slowest = Math.max(slowest, performance.now() - at);
      }
      times[f] = Math.round(slowest);
    }
    evidence["one small directory beside the others: reading (ms)"] = times;
    expect(Math.max(...Object.values(times))).toBeLessThan(1_000);
  }, 120_000);

  it("names for 5,000 role assignments", async () => {
    const [row] = await sql<{ client: string }[]>`
      select client_id client from public.cloud_connections
       where organization_id = ${org} and external_tenant_id = 'e2000000-0000-4000-8000-000000000002'`;
    const repo = new LiveRepository(owner.client, org, owner.id);
    const at = performance.now();
    const names = await repo.directoryNames(
      row!.client,
      range(5_000, (i) => id(1, i)),
    );
    evidence["names for 5,000 role assignments (ms)"] = Math.round(performance.now() - at);
    expect(names).toHaveLength(5_000);
  }, 60_000);
});
