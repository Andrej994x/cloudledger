import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphConnectionInput } from "@/lib/validation/connections";

/**
 * Connecting Microsoft Graph and replacing its secret (plan 3.4, 6.1): order of the checks, what
 * is confirmed first, and that nothing is stored when a check fails. The database functions are
 * covered by pgTAP 035; Microsoft is replaced by scripted results.
 */
type Result = { data: unknown; error: { code?: string; message?: string } | null };
const ok = (data: unknown = null): Result => ({ data, error: null });
const refused = (code: string): Result => ({ data: null, error: { code, message: "x" } });

const CLIENT = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const TENANT = "00000000-0000-4000-8000-0000000000d1";
const CONN = "00000000-0000-4000-8000-0000000000c1";

const rpc = vi.fn<(name: string, args?: Record<string, unknown>) => Promise<Result>>();
let answers: Record<string, Result>;
let connections: Record<string, unknown>[];
let single: Record<string, unknown> | null;
let connectionsFail = false;
let member: Result;
const from = (table: string) => {
  const result = () =>
    table === "clients"
      ? ok({ id: CLIENT, organization_id: "org" })
      : table === "organization_members"
        ? member
        : connectionsFail
          ? refused("57014")
          : ok(single && table === "cloud_connections" ? single : connections);
  const proxy: unknown = new Proxy(
    {},
    {
      get: (_t, prop) =>
        prop === "then"
          ? (resolve: (v: Result) => unknown) => Promise.resolve(result()).then(resolve)
          : () => proxy,
    },
  );
  return proxy;
};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc, from }),
  getAuthenticatedUser: async () => ({ id: "00000000-0000-4000-8000-0000000000aa" }),
}));
const mfa = { recent: true };
vi.mock("@/server/mfa", () => ({
  hasRecentMfa: async () => mfa.recent,
  isStepUpError: () => false,
  STEP_UP_RESULT: { ok: false, stepUp: true, error: "step up" },
}));
const live = vi.fn(async () => ({}) as unknown);
vi.mock("@/server/live-session", () => ({ getLiveSession: live }));
vi.mock("@/lib/encryption/vault", () => ({
  sealCredential: () => ({ keyVersion: 1, iv: "iv", authTag: "tag", ciphertext: "sealed" }),
}));
const GOOD = {
  ok: true,
  sources: {},
  permissions: {
    result: "read_only",
    checkedAt: "",
    write: [],
    extraRead: [],
    unclear: [],
    missing: [],
  },
};
const checkGraphAccess = vi.fn<(i: unknown) => Promise<unknown>>();
const recordGraphCheck = vi.fn(async () => {});
const recordPermissionCheck = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/server/graph-access", () => ({
  checkGraphAccess,
  recordGraphCheck,
  recordPermissionCheck,
}));

const { connectMicrosoftGraph, replaceGraphSecret } =
  await import("@/server/graph-connection-actions");

const input: GraphConnectionInput = {
  clientId: CLIENT,
  displayName: "Entra",
  tenantId: TENANT,
  applicationId: "00000000-0000-4000-8000-0000000000e1",
  clientSecret: "TEST_ONLY_secret",
  wholeTenant: true,
};
const called = (name: string) => rpc.mock.calls.filter(([n]) => n === name);

beforeEach(() => {
  vi.clearAllMocks();
  mfa.recent = true;
  live.mockResolvedValue({});
  connections = [];
  single = null;
  connectionsFail = false;
  member = ok({ client_access: "all" });
  answers = {
    check_rate_limit: ok(true),
    can_create_connection: ok(true),
    can_manage_connection: ok(true),
  };
  rpc.mockImplementation(async (name) => answers[name] ?? ok());
  checkGraphAccess.mockResolvedValue(GOOD);
});

describe("connecting", () => {
  it("checks, stores the sealed secret in one call and queues the first read", async () => {
    const res = await connectMicrosoftGraph(input);
    expect(res).toMatchObject({ ok: true, syncQueued: true });
    const [[, args]] = called("create_graph_connection") as [[string, Record<string, unknown>]];
    expect(args).toMatchObject({ p_client: CLIENT, p_tenant_id: TENANT, p_ciphertext: "sealed" });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("TEST_ONLY_secret");
    expect(JSON.stringify(res)).not.toContain("TEST_ONLY_secret");
    expect(recordGraphCheck).toHaveBeenCalledOnce();
  });

  it("startSync: false checks and stores the same, and queues no read", async () => {
    const res = await connectMicrosoftGraph({ ...input, startSync: false });
    expect(res).toMatchObject({ ok: true, syncQueued: false });
    expect(called("create_graph_connection")).toHaveLength(1);
    expect(recordGraphCheck).toHaveBeenCalledOnce();
    expect(called("request_sync")).toEqual([]);
  });

  it("without knowing who else uses the tenant nothing is asked or stored (GR-04)", async () => {
    connectionsFail = true;
    const res = await connectMicrosoftGraph(input);
    expect(res).toMatchObject({ ok: false });
    expect((res as { error: string }).error).toContain("could not check which clients");
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect(called("create_graph_connection")).toEqual([]);
  });

  it("without the whole-tenant confirmation nothing is asked", async () => {
    const res = await connectMicrosoftGraph({
      ...input,
      wholeTenant: undefined,
    } as unknown as GraphConnectionInput);
    expect(res).toMatchObject({ ok: false, field: "wholeTenant" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["no recent authenticator code", () => (mfa.recent = false)],
    ["an ended session", () => live.mockResolvedValue(null)],
    ["the rate limit", () => (answers.check_rate_limit = ok(false))],
    ["a client the caller cannot manage", () => (answers.can_create_connection = ok(false))],
  ])("%s stops before Microsoft is contacted", async (_what, arrange) => {
    arrange();
    expect((await connectMicrosoftGraph(input)).ok).toBe(false);
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect(called("create_graph_connection")).toEqual([]);
  });

  it("asks first when the tenant differs from Azure's or serves other clients (GR-04)", async () => {
    connections = [
      { provider: "azure", client_id: CLIENT, external_tenant_id: "t-other", status: "active" },
      {
        provider: "microsoft_graph",
        client_id: OTHER,
        external_tenant_id: TENANT.toUpperCase(),
        status: "active",
        clients: { name: "Second client" },
      },
    ];
    const first = await connectMicrosoftGraph(input);
    expect(first).toMatchObject({ ok: false });
    if (first.ok) return;
    expect(first.confirm!.map((w) => w.code)).toEqual(["other_tenant", "tenant_in_other_clients"]);
    expect(first.confirm![1]!.text).toContain("Second client");
    expect(first.confirm![1]!.text).toContain("whole tenant");
    expect(checkGraphAccess).not.toHaveBeenCalled();
    // One of two confirmed is not enough.
    expect((await connectMicrosoftGraph({ ...input, confirmed: ["other_tenant"] })).ok).toBe(false);
    expect(checkGraphAccess).not.toHaveBeenCalled();
    const second = await connectMicrosoftGraph({
      ...input,
      confirmed: ["other_tenant", "tenant_in_other_clients"],
    });
    expect(second.ok).toBe(true);
  });

  // Whether the database really hides the other client: tests/integration/graph-tenant-notice.
  it("a second directory of the client is connected; the same one is refused before Microsoft", async () => {
    const graph = (tenant: string, client = CLIENT) => ({
      provider: "microsoft_graph",
      client_id: client,
      external_tenant_id: tenant,
      status: "active",
      clients: { name: "Second client" },
    });
    connections = [graph("00000000-0000-4000-8000-0000000000f9")];
    expect((await connectMicrosoftGraph(input)).ok).toBe(true);
    expect(called("create_graph_connection")).toHaveLength(1);
    vi.clearAllMocks();
    connections = [graph(TENANT.toUpperCase())];
    const again = await connectMicrosoftGraph(input);
    expect(again).toMatchObject({
      ok: false,
      field: "tenantId",
      error: expect.stringContaining("already has a Microsoft Graph connection") as string,
    });
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect(called("create_graph_connection")).toEqual([]);
  });

  it("a member who does not see every client confirms a note that names nobody (CX-B-01)", async () => {
    member = ok({ client_access: "restricted" });
    const first = await connectMicrosoftGraph(input);
    if (first.ok) throw new Error("connected without the note");
    expect(first.confirm!.map((w) => w.code)).toEqual(["unseen_clients"]);
    expect(first.confirm![0]!.text).toMatch(/This note appears for every tenant/);
    expect(first.confirm![0]!.text).not.toContain(TENANT);
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect((await connectMicrosoftGraph({ ...input, confirmed: ["unseen_clients"] })).ok).toBe(
      true,
    );
  });

  it.each([
    ["their access cannot be read", () => refused("57014")],
    ["they are no longer a member", () => ok(null)],
  ])("nothing is asked or stored when %s", async (_what, answer) => {
    member = answer();
    const res = await connectMicrosoftGraph(input);
    expect(res).toMatchObject({ ok: false });
    expect(res).not.toHaveProperty("confirm");
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect(called("create_graph_connection")).toEqual([]);
  });

  it("a failed check stores nothing and names the field", async () => {
    checkGraphAccess.mockResolvedValue({ ok: false, reason: "secret", message: "Rejected" });
    expect(await connectMicrosoftGraph(input)).toEqual({
      ok: false,
      error: "Rejected",
      field: "clientSecret",
      health: expect.objectContaining({ state: "failed", summary: "Rejected" }) as object,
    });
    expect(called("create_graph_connection")).toEqual([]);
  });

  it.each([
    ["CLG01", "applicationId", /^This application cannot be connected here\. In one organization/],
    ["23505", "tenantId", /already has a Microsoft Graph connection/],
    ["42501", "clientId", /client you can manage/],
  ])("the database refuses with %s", async (code, field, text) => {
    answers.create_graph_connection = refused(code);
    const res = await connectMicrosoftGraph(input);
    expect(res).toMatchObject({ ok: false, field });
    expect((res as { error: string }).error).toMatch(text);
    expect(recordGraphCheck).not.toHaveBeenCalled();
  });
});

describe("replacing the secret", () => {
  const graphConn = {
    id: CONN,
    provider: "microsoft_graph",
    auth_method: "service_principal",
    external_tenant_id: TENANT,
    application_id: input.applicationId,
  };
  const replace = () =>
    replaceGraphSecret({ connectionId: CONN, clientSecret: "TEST_ONLY_new", secretExpiresOn: "" });

  it("tests the new secret against the stored tenant and application, never entered ones", async () => {
    single = graphConn;
    expect((await replace()).ok).toBe(true);
    expect(checkGraphAccess).toHaveBeenCalledWith({
      tenantId: TENANT,
      clientId: input.applicationId,
      clientSecret: "TEST_ONLY_new",
    });
    expect(called("replace_connection_credential")).toHaveLength(1);
  });

  it("keeps the earlier secret when the new one fails", async () => {
    single = graphConn;
    checkGraphAccess.mockResolvedValue({ ok: false, reason: "secret", message: "Rejected." });
    expect(await replace()).toEqual({
      ok: false,
      error: "Rejected. The previous secret is unchanged.",
      health: expect.objectContaining({ state: "failed", summary: "Rejected." }) as object,
    });
    expect(called("replace_connection_credential")).toEqual([]);
  });

  const WRITE = { ...GOOD.permissions, result: "write", write: ["User.ReadWrite.All"] };
  const stored = { ...WRITE, checkedAt: "2026-12-24T10:00:00Z" };

  it("a check that could not be made does not lift an earlier write finding (GR-10)", async () => {
    single = { ...graphConn, permission_check: stored };
    checkGraphAccess.mockResolvedValue({
      ...GOOD,
      permissions: { ...GOOD.permissions, result: "not_checked" },
    });
    const res = await replace();
    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toContain("User.ReadWrite.All");
    expect((res as { error: string }).error).toContain("The previous secret is unchanged");
    expect(called("replace_connection_credential")).toEqual([]);
    expect(called("request_sync")).toEqual([]);
    expect(recordGraphCheck).not.toHaveBeenCalled();
  });

  it("a check that shows it is gone accepts the new secret", async () => {
    single = { ...graphConn, permission_check: stored };
    expect((await replace()).ok).toBe(true);
    expect(called("replace_connection_credential")).toHaveLength(1);
  });

  it("a write permission found while replacing is remembered on the connection", async () => {
    single = graphConn;
    checkGraphAccess.mockResolvedValue({
      ok: false,
      reason: "permission",
      message: "Write.",
      permissions: WRITE,
    });
    expect((await replace()).ok).toBe(false);
    expect(recordPermissionCheck).toHaveBeenCalledWith(CONN, expect.any(String), WRITE);
    expect(called("replace_connection_credential")).toEqual([]);
  });

  it("refuses an Azure connection", async () => {
    single = { ...graphConn, provider: "azure" };
    expect((await replace()).ok).toBe(false);
    expect(checkGraphAccess).not.toHaveBeenCalled();
  });
});
