import { beforeEach, describe, expect, it } from "vitest";
import { notChecked, readsMembersTogether } from "@/lib/cloud/providers/graph/permissions";
import {
  readApiPermissions,
  readRelation,
  type RelationLimits,
  type RelationRow,
} from "@/lib/cloud/providers/graph/relations";
import {
  apiDefinitionRequest,
  GROUP_MEMBERS_TOGETHER,
  isAllowedGraphPath,
  RELATION_REQUESTS,
  relationRequest,
  REQUIRED_PERMISSIONS,
  SOURCE_REQUESTS,
} from "@/lib/cloud/providers/graph/requests";
import {
  assertGraphRead,
  GraphTransport,
  type GraphTransportOptions,
} from "@/lib/cloud/providers/graph/transport";
import { DIRECTORY_RELATIONS, type DirectoryRelation } from "@/lib/domain/directory";
import {
  application,
  federated,
  grant,
  group,
  MockGraph,
  ref,
  REQUIRED,
  servicePrincipal,
  type MockTenant,
  type Row,
} from "../../graph/mock-graph";

/**
 * Owners, granted permissions, federated credentials and members, against a synthetic Graph that
 * follows Microsoft's documented limits. It does not verify the behaviour of the real service.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const APP = "20000000-0000-4000-8000-000000000001";
const id = (n: number, kind = 3) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const people = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ref("user", id(from + i, 7)));
const LIMITS: RelationLimits = { single: 100, perObject: 1_000, total: 10_000, parallel: 2 };

let mock: MockGraph;
let tenant: MockTenant;
beforeEach(() => {
  mock = new MockGraph();
  mock.pageSize = 3;
  tenant = mock.tenant(TENANT, {
    apps: { [APP]: { secret: "TEST_ONLY", permissions: [...REQUIRED] } },
  });
});

function transport(opts: GraphTransportOptions = {}) {
  return new GraphTransport(
    mock.tokenProvider({ tenantId: TENANT, clientId: APP, clientSecret: "TEST_ONLY" }),
    { fetch: mock.fetch, sleep: async () => {}, maxRetries: 1, ...opts },
  );
}

async function read(
  relation: DirectoryRelation,
  limits: Partial<RelationLimits> = {},
  opts: { together?: boolean } = {},
) {
  const rows: RelationRow[] = [];
  const result = await readRelation(
    transport(),
    relation,
    async () =>
      (relation === "group_member"
        ? tenant.groups
        : relation === "granted_permission" || relation === "service_principal_owner"
          ? tenant.servicePrincipals
          : tenant.applications
      ).map((r) => ({
        id: String(r.id),
        ...(Array.isArray(r.groupTypes)
          ? { microsoft365: (r.groupTypes as string[]).includes("Unified") }
          : {}),
      })),
    async (more) => void rows.push(...more),
    { limits: { ...LIMITS, ...limits }, ...opts },
  );
  /** What the database makes of the parts of one object. */
  const of = (object: string) => {
    const mine = rows.filter((r) => r.object_id === object);
    const states = new Set(mine.map((r) => r.state));
    return {
      state: states.has("not_read")
        ? "not_read"
        : states.has("partial")
          ? "partial"
          : mine.length
            ? "complete"
            : null,
      reason: mine.find((r) => r.reason)?.reason,
      paged: mine.some((r) => r.paged),
      keys: mine.flatMap((r) => r.links.map((l) => l.key)).sort(),
      links: mine.flatMap((r) => r.links),
    };
  };
  return { rows, result, of };
}

describe("requests", () => {
  it("are GET requests of v1.0 for fixed paths with a fixed selection", () => {
    const all = [
      ...Object.values(SOURCE_REQUESTS),
      ...Object.values(RELATION_REQUESTS),
      ...DIRECTORY_RELATIONS.map((r) => relationRequest(r, id(1))),
      apiDefinitionRequest({ id: id(1) }),
      apiDefinitionRequest({ appId: APP }),
    ];
    for (const r of all) {
      expect(isAllowedGraphPath(r.path), r.path).toBe(true);
      expect(r.path.startsWith("/v1.0/")).toBe(true);
      expect(r.select).not.toMatch(/\*|secretText|hint/);
    }
  });

  it.each([
    "/v1.0/groups/30000000-0000-4000-8000-000000000001/owners",
    "/v1.0/groups/30000000-0000-4000-8000-000000000001/transitiveMembers",
    "/v1.0/oauth2PermissionGrants",
    "/v1.0/servicePrincipals/30000000-0000-4000-8000-000000000001/oauth2PermissionGrants",
    "/v1.0/applications/30000000-0000-4000-8000-000000000001/addPassword",
    "/v1.0/users/30000000-0000-4000-8000-000000000001",
    "/beta/groups/30000000-0000-4000-8000-000000000001/members",
  ])("%s is not among them", (path) => {
    expect(isAllowedGraphPath(path)).toBe(false);
  });

  it("an expansion CloudLedger did not write is refused before it is sent", () => {
    const request = RELATION_REQUESTS.application_owner;
    const url = (q: string) => new URL(`https://graph.microsoft.com${request.path}?${q}`);
    expect(() =>
      assertGraphRead("GET", url("$select=id&$expand=owners($select=id)"), request),
    ).not.toThrow();
    expect(() => assertGraphRead("GET", url("$select=id&$expand=owners"), request)).toThrow();
    expect(() => assertGraphRead("GET", url("$select=id"), request)).toThrow();
    expect(() =>
      assertGraphRead(
        "GET",
        new URL("https://graph.microsoft.com/v1.0/applications?$expand=owners($select=id)"),
        SOURCE_REQUESTS.application,
      ),
    ).toThrow();
  });

  it("an id that is not one never becomes part of a path", () => {
    expect(() => relationRequest("group_member", "x/../users")).toThrow(/Invalid object id/);
    expect(() => apiDefinitionRequest({ appId: "a')/owners" })).toThrow(/Invalid object id/);
  });
});

describe("owners", () => {
  it("are read for many registrations per request, with type and id only", async () => {
    tenant.applications = Array.from({ length: 7 }, (_, i) =>
      application(id(i), id(i, 4), `app ${i}`, {
        owners: [ref("user", id(1, 7)), ref("servicePrincipal", id(2, 5))],
      }),
    );
    const { result, of, rows } = await read("application_owner");
    expect(result).toMatchObject({ objects: 7, links: 14, unread: {}, transient: null });
    expect(of(id(3))).toMatchObject({ state: "complete", keys: [id(2, 5), id(1, 7)] });
    expect(
      of(id(3))
        .links.map((l) => l.target_type)
        .sort(),
    ).toEqual(["servicePrincipal", "user"]);
    expect(mock.calls.map((c) => c.source)).toEqual(Array(3).fill("applications.owners"));
    expect(JSON.stringify(rows)).not.toContain("private name");
  });

  it("a registration is without an owner only after its own list said so", async () => {
    tenant.applications = [application(id(1), id(1, 4), "none"), application(id(2), id(2, 4), "x")];
    mock.objectFaults.set(id(2), { status: 403, code: "Authorization_RequestDenied" });
    const { result, of } = await read("application_owner");
    expect(of(id(1))).toMatchObject({ state: "complete", keys: [] });
    expect(of(id(2))).toMatchObject({ state: "not_read", reason: "refused" });
    expect(result.unread).toEqual({ refused: 1 });
  });

  it("twenty owners may be a cut-off answer, so the object is read alone to its last page", async () => {
    tenant.applications = [application(id(1), id(1, 4), "many", { owners: people(25) })];
    const { result, of } = await read("application_owner");
    expect(of(id(1))).toMatchObject({ state: "complete", paged: true });
    expect(of(id(1)).keys).toHaveLength(25);
    expect(result).toMatchObject({ objects: 1, links: 25 });
    expect(mock.calls.filter((c) => c.source === "application.owners")).toHaveLength(9);
  });

  it("an owner without readable details still counts", async () => {
    tenant.applications = [
      application(id(1), id(1, 4), "limited", {
        owners: [{ "@odata.type": "#microsoft.graph.somethingNew", id: id(9, 7) }],
      }),
    ];
    const { of } = await read("application_owner");
    expect(of(id(1)).links).toEqual([
      { key: id(9, 7), target_type: "somethingNew", target_id: id(9, 7) },
    ]);
  });

  it("a page that fails after the first leaves the object unread, not shorter", async () => {
    tenant.applications = [
      application(id(1), id(1, 4), "cut", { owners: people(25) }),
      application(id(2), id(2, 4), "fine", { owners: people(1) }),
    ];
    mock.objectFaults.set(id(1), { status: 503, code: "ServiceUnavailable", fromPage: 2 });
    const { of, result } = await read("application_owner");
    expect(of(id(1))).toMatchObject({ state: "not_read", reason: "failed" });
    expect(result.transient).toEqual({ retryAfterMs: null });
    expect(of(id(2)).state).toBe("complete");
  });
});

describe("group members with only the permissions CloudLedger asks for", () => {
  const asked = () => mock.calls.map((c) => [c.source, c.status]);

  it("each group alone, without the combined request that is always refused", async () => {
    tenant.groups = [
      group(id(1), "security", { members: [...people(4), ref("servicePrincipal", id(2, 5))] }),
      group(id(2), "nobody"),
      group(id(3), "team", { groupTypes: ["Unified"], members: people(2) }),
      group(id(4), "secret", {
        groupTypes: ["Unified"],
        visibility: "HiddenMembership",
        members: people(3),
      }),
    ];
    const { of, result } = await read("group_member", {}, { together: false });
    expect(asked().every(([source, status]) => source === "group.members" && status === 200)).toBe(
      true,
    );
    // Only a Microsoft 365 group can hide its members, and nothing tells whether this one does.
    // Every other group can hold service principals, which the list leaves out.
    for (const n of [1, 2])
      expect(of(id(n))).toMatchObject({
        state: "partial",
        reason: "service_principals_not_listed",
      });
    for (const n of [3, 4])
      expect(of(id(n))).toMatchObject({ state: "partial", reason: "visibility_unknown" });
    expect(of(id(1)).keys).toHaveLength(4);
    expect(of(id(4)).keys).toHaveLength(0);
    expect(result).toMatchObject({ objects: 4, links: 6, unread: {} });
  });

  it("a directory without groups needs no request at all", async () => {
    const { rows, result } = await read("group_member", {}, { together: false });
    expect(mock.calls).toEqual([]);
    expect(rows).toEqual([]);
    expect(result).toEqual({ objects: 0, links: 0, unread: {}, transient: null });
  });

  it("the combined request, where it is tried and refused, still falls back", async () => {
    tenant.groups = [group(id(1), "security", { members: people(2) })];
    const { of } = await read("group_member");
    expect(asked()).toEqual([
      ["groups.members", 403],
      ["group.members", 200],
    ]);
    expect(of(id(1))).toMatchObject({ state: "partial", reason: "service_principals_not_listed" });
  });

  it("a stored group whose type is not known may hide its members", async () => {
    const row = group(id(1), "no type", { members: people(2) });
    delete row.groupTypes;
    tenant.groups = [row];
    const { of } = await read("group_member", {}, { together: false });
    expect(of(id(1))).toMatchObject({ state: "partial", reason: "visibility_unknown" });
  });
});

describe("which permissions allow the combined request", () => {
  it.each([
    [[], false],
    [["AuditLog.Read.All"], false],
    [["User.Read.All"], false],
    [["GroupMember.Read.All"], true],
    [["Group.Read.All"], true],
    [["AuditLog.Read.All", "Directory.Read.All"], true],
  ])("%j: %s", (extraRead, together) => {
    expect(readsMembersTogether({ ...notChecked(new Date().toISOString()), extraRead })).toBe(
      together,
    );
  });

  it("none of them is asked for", () => {
    for (const p of GROUP_MEMBERS_TOGETHER) expect(REQUIRED_PERMISSIONS).not.toContain(p);
  });
});

describe("group members with a wider permission the customer granted anyway", () => {
  const member = (n: number, more: Row = {}) => group(id(n), `group ${n}`, more);
  beforeEach(() => void tenant.apps[APP]!.permissions.push("GroupMember.Read.All"));

  it("a group with few members is complete, service principals and nested groups included", async () => {
    tenant.groups = [
      member(1, {
        members: [ref("user", id(1, 7)), ref("servicePrincipal", id(2, 5)), ref("group", id(3))],
      }),
      member(2),
    ];
    const { of } = await read("group_member");
    expect(of(id(1))).toMatchObject({ state: "complete", keys: [id(3), id(2, 5), id(1, 7)] });
    expect(of(id(2))).toMatchObject({ state: "complete", keys: [] });
  });

  it("a larger group keeps the service principals only the combined answer shows", async () => {
    tenant.groups = [member(1, { members: [ref("servicePrincipal", id(2, 5)), ...people(24)] })];
    const { of } = await read("group_member");
    expect(of(id(1))).toMatchObject({
      state: "partial",
      reason: "service_principals_not_listed",
      paged: true,
    });
    expect(of(id(1)).keys).toHaveLength(25);
    expect(of(id(1)).keys).toContain(id(2, 5));
  });

  it("hidden members are never presented as an empty group", async () => {
    tenant.groups = [member(1, { visibility: "HiddenMembership", members: people(5) })];
    const { of } = await read("group_member");
    expect(of(id(1))).toMatchObject({ state: "partial", reason: "hidden_membership", keys: [] });
  });

  it("an answer without the visibility does not claim to be complete", async () => {
    const row = member(1, { members: people(2) });
    delete row.visibility;
    tenant.groups = [row];
    const { of } = await read("group_member");
    expect(of(id(1))).toMatchObject({ state: "partial", reason: "visibility_unknown" });
  });

  it("a group that never had a visibility chosen is not a hidden one", async () => {
    // Microsoft's own example of the list has "visibility": null.
    tenant.groups = [member(1, { visibility: null, members: people(2) })];
    const { of } = await read("group_member");
    expect(of(id(1))).toMatchObject({ state: "complete" });
  });

  it("the limit of one relation also counts what combined answers bring", async () => {
    tenant.groups = [1, 2, 3].map((n) => member(n, { members: people(2, n * 10) }));
    const { of, result } = await read("group_member", { total: 4 });
    expect([1, 2, 3].map((n) => of(id(n)).state)).toEqual(["complete", "complete", "not_read"]);
    expect(of(id(3)).reason).toBe("limit");
    expect(result).toMatchObject({ links: 4, unread: { limit: 1 } });
  });

  it("a group above the limit says so and stores none of its members as the whole", async () => {
    tenant.groups = [member(1, { members: people(40) }), member(2, { members: people(2) })];
    const { of, result } = await read("group_member", { perObject: 30 });
    expect(of(id(1))).toMatchObject({ state: "not_read", reason: "too_many" });
    expect(result.unread).toEqual({ too_many: 1 });
    expect(of(id(2)).state).toBe("complete");
  });
});

describe("permissions and federated credentials", () => {
  const API = id(1, 5);

  it("a granted permission is the API and the permission, not the name of the application", async () => {
    tenant.servicePrincipals = [
      servicePrincipal(id(1), APP, "app", {
        appRoleAssignments: [grant(API, "Microsoft Graph", id(8, 8))],
      }),
    ];
    const { of } = await read("granted_permission");
    expect(of(id(1)).links).toEqual([
      {
        key: `${API}:${id(8, 8)}`,
        target_type: "servicePrincipal",
        target_id: API,
        details: {
          roleId: id(8, 8),
          resourceName: "Microsoft Graph",
          grantedAt: "2026-02-01T00:00:00.000Z",
        },
      },
    ]);
  });

  it("a federated credential has an issuer, a subject and an audience, and no description", async () => {
    tenant.applications = [
      application(id(1), id(1, 4), "app", {
        federatedIdentityCredentials: [federated("fic-1", "deploy", "repo:org/app:ref:main")],
      }),
    ];
    const { of } = await read("federated_credential");
    expect(of(id(1)).links[0]!.details).toEqual({
      name: "deploy",
      issuer: "https://token.actions.githubusercontent.com",
      subject: "repo:org/app:ref:main",
      audiences: ["api://AzureADTokenExchange"],
    });
  });

  it("only the names of the wanted permissions are kept", async () => {
    tenant.servicePrincipals = [
      servicePrincipal(API, id(9, 4), "api", {
        appRoles: [
          { id: id(1, 8), value: "Things.Read.All", displayName: "Read things" },
          { id: id(2, 8), value: "Things.Write.All", displayName: "Write things" },
        ],
        oauth2PermissionScopes: [
          { id: id(3, 8), value: "Things.Read", adminConsentDisplayName: "Read my things" },
        ],
      }),
    ];
    const wanted = new Set([`role:${id(1, 8)}`, `scope:${id(3, 8)}`]);
    const found = await readApiPermissions(transport(), { id: API }, wanted);
    expect(found).toEqual({
      resource_id: API,
      resource_app_id: id(9, 4),
      permissions: [
        { id: id(1, 8), kind: "role", value: "Things.Read.All", name: "Read things" },
        { id: id(3, 8), kind: "scope", value: "Things.Read", name: "Read my things" },
      ],
    });
    expect(await readApiPermissions(transport(), { appId: id(9, 4) }, wanted)).toEqual(found);
    // An API that is not in this tenant.
    expect(await readApiPermissions(transport(), { appId: id(7, 4) }, wanted)).toBeNull();
  });
});

describe("failures", () => {
  const apps = (n: number) => {
    tenant.applications = Array.from({ length: n }, (_, i) =>
      application(id(i), id(i, 4), `app ${i}`, { owners: people(1) }),
    );
  };

  it("a refused combined request falls back to the documented single ones", async () => {
    apps(3);
    mock.fault(TENANT, "applications.owners", { status: 400, code: "BadRequest" });
    const { result } = await read("application_owner");
    expect(result).toMatchObject({ objects: 3, links: 3, unread: {} });
  });

  it("without a single answer the relation fails as a whole", async () => {
    apps(30);
    mock.fault(TENANT, "applications.owners", { status: 403, code: "Authorization_RequestDenied" });
    mock.fault(TENANT, "application.owners", { status: 403, code: "Authorization_RequestDenied" });
    await expect(read("application_owner")).rejects.toMatchObject({
      capabilityStatus: "missing_permission",
    });
    // It does not ask for every object.
    expect(mock.calls.filter((c) => c.source === "application.owners").length).toBeLessThan(15);
  });

  it("throttling stops the read; an interrupted combined list stores nothing as complete", async () => {
    apps(9);
    mock.fault(TENANT, "applications.owners", {
      status: 429,
      code: "TooManyRequests",
      retryAfterSeconds: 600,
      fromPage: 1,
    });
    await expect(read("application_owner")).rejects.toMatchObject({
      throttled: true,
      retryAfterMs: 600_000,
    });
  });

  it("more objects than one run reads alone wait, in the order the caller gives", async () => {
    tenant.applications = Array.from({ length: 5 }, (_, i) =>
      application(id(i), id(i, 4), `app ${i}`),
    );
    const rows: RelationRow[] = [];
    const result = await readRelation(
      transport(),
      "application_owner",
      async () => [],
      async (more) => void rows.push(...more),
      { limits: { ...LIMITS, single: 2 }, order: async (ids) => [...ids].reverse() },
    );
    expect(result).toMatchObject({ objects: 2, unread: { limit: 3 } });
    expect(rows.filter((r) => r.state === "complete").map((r) => r.object_id)).toEqual([
      id(4),
      id(3),
    ]);
  });

  it("an object that is not found any more is unread, not without an owner", async () => {
    apps(1);
    tenant.applications[0]!.owners = [];
    mock.objectFaults.set(id(0), { status: 404, code: "Request_ResourceNotFound" });
    const { of, result } = await read("application_owner");
    expect(of(id(0))).toMatchObject({ state: "not_read", reason: "failed" });
    expect(result).toMatchObject({ objects: 0, unread: { failed: 1 } });
  });

  it("an entry without its identifiers makes the read incomplete, not shorter", async () => {
    tenant.servicePrincipals = [
      servicePrincipal(id(1), APP, "app", { appRoleAssignments: [{ id: "x" }] }),
    ];
    await expect(read("granted_permission")).rejects.toThrow(/incomplete/);
  });
});
