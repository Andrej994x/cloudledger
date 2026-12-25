import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphReadClient } from "@/lib/cloud/providers/graph/reader";
import { GraphTransport } from "@/lib/cloud/providers/graph/transport";
import {
  application,
  group,
  MockGraph,
  REQUIRED,
  servicePrincipal,
  user,
} from "../../graph/mock-graph";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
const { checkGraphAccess } = await import("@/server/graph-access");

/** The check before anything is stored (plan 3.4), against the synthetic Microsoft Graph. */
const TENANT = "c2000000-0000-4000-8000-000000000001";
const APP = "c2a00000-0000-4000-8000-000000000001";
const input = { tenantId: TENANT, clientId: APP, clientSecret: "mock-secret" };
const id = (n: number) => `c2b00000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let graph: MockGraph;
beforeEach(() => {
  graph = new MockGraph();
  graph.tenant(TENANT, {
    apps: { [APP]: { secret: "mock-secret", permissions: [...REQUIRED] } },
    users: [1, 2, 3, 4, 5].map((n) => user(id(n), `Person ${n}`, "two.example")),
    groups: [group(id(10), "Group")],
    applications: [application(id(20), id(120), "App")],
    servicePrincipals: [servicePrincipal(id(30), id(120), "App")],
  });
});
const app = () => graph.tenants.get(TENANT)!.apps[APP]!;
const check = (over: Partial<typeof input> = {}) => {
  const i = { ...input, ...over };
  return checkGraphAccess(
    i,
    new GraphReadClient(
      new GraphTransport(graph.tokenProvider(i), {
        fetch: graph.fetch,
        maxRetries: 0,
        sleep: async () => {},
      }),
    ),
  );
};

describe("checking an application before it is stored", () => {
  it("reads one page of one row per list and never follows a list", async () => {
    graph.pageSize = 100;
    const res = await check();
    expect(res).toMatchObject({ ok: true, permissions: { result: "read_only", missing: [] } });
    const lists = graph.calls.filter((c) => c.source !== "permissions");
    expect(lists.map((c) => c.source).sort()).toEqual([
      "applications",
      "groups",
      "servicePrincipals",
      "users",
    ]);
    expect(lists.every((c) => c.page === 0 && c.url.includes("$top=1"))).toBe(true);
    expect(graph.calls.every((c) => c.method === "GET")).toBe(true);
    // A check is not a read: no list gets a date of a complete read.
    if (res.ok)
      for (const s of Object.values(res.sources)) {
        expect(s).toMatchObject({ status: "available", source: "connection_check" });
        expect(s).not.toHaveProperty("lastCompleteAt");
      }
  });

  it("one missing permission is named; the others are available", async () => {
    app().permissions = ["User.ReadBasic.All", "Application.Read.All"];
    const res = await check();
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.sources.directory_groups).toMatchObject({ status: "missing_permission" });
    expect(res.sources.directory_groups!.message).toContain("Group.ReadBasic.All");
    expect(res.sources.directory_users!.status).toBe("available");
    expect(res.permissions.missing).toEqual(["Group.ReadBasic.All"]);
  });

  it("no permission at all refuses the connection", async () => {
    app().permissions = [];
    expect(await check()).toMatchObject({ ok: false, reason: "permission" });
  });

  it.each(["User.ReadWrite.All", "Mail.Send", "Directory.ReadWrite.All"])(
    "%s refuses the connection before any list is asked (GR-10)",
    async (name) => {
      app().permissions.push(name);
      const res = await check();
      expect(res).toMatchObject({ ok: false, reason: "permission" });
      expect((res as { message: string }).message).toContain(name);
      expect(res).toMatchObject({ permissions: { result: "write", write: [name] } });
      expect(graph.calls.every((c) => c.source === "permissions")).toBe(true);
    },
  );

  it("an additional read permission is accepted and listed", async () => {
    app().permissions.push("AuditLog.Read.All");
    expect(await check()).toMatchObject({
      ok: true,
      permissions: { result: "read_only", extraRead: ["AuditLog.Read.All"] },
    });
  });

  it("a permission of another API is unclear, not read-only", async () => {
    app().extraAssignments = [
      { appRoleId: id(99), resourceId: id(98), resourceDisplayName: "Some other API" },
    ];
    expect(await check()).toMatchObject({ ok: true, permissions: { result: "unclear" } });
  });

  it("without Application.Read.All the permissions are not checked, and that is said", async () => {
    app().permissions = ["User.ReadBasic.All"];
    expect(await check()).toMatchObject({ ok: true, permissions: { result: "not_checked" } });
  });

  it.each([
    ["wrong secret", { clientSecret: "other" }, "secret"],
    ["another tenant", { tenantId: "c2000000-0000-4000-8000-000000000009" }, "tenant"],
    ["another application", { clientId: "c2a00000-0000-4000-8000-000000000009" }, "application"],
  ] as const)("%s: names the field and sends no list request", async (_what, over, reason) => {
    const res = await check(over);
    expect(res).toMatchObject({ ok: false, reason });
    expect(graph.calls).toEqual([]);
    expect(JSON.stringify(res)).not.toContain("other");
  });

  it("a removed, disabled or expired application is told apart", async () => {
    app().signIn = "removed";
    expect(await check()).toMatchObject({ reason: "application" });
    app().signIn = "disabled";
    expect(await check()).toMatchObject({ reason: "application" });
    app().signIn = "secret_expired";
    expect(await check()).toMatchObject({ reason: "secret" });
  });

  it("no message carries Microsoft's own text", async () => {
    graph.fault(TENANT, "users", { status: 500, code: "PrivateCode" });
    const res = JSON.stringify(await check());
    expect(res).not.toContain("private detail");
    expect(res).not.toContain("PrivateCode");
  });
});
