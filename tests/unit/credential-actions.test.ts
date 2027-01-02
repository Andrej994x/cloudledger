import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F-254 / F-255 regression tests: connection actions and demo provisioning report the real
 * outcome of their database operations. The database itself is replaced by scripted fakes;
 * the transactional behaviour is covered by tests/integration/credential-lifecycle.test.ts.
 */

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const ok = (data: unknown = null): Result => ({ data, error: null });
const fail = (code = "XX000"): Result => ({ data: null, error: { code, message: "boom" } });

/** A query-builder stand-in: every method chains, awaiting it yields `result`. */
function chain(result: Result) {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then")
          return (resolve: (v: Result) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject);
        return () => proxy;
      },
    },
  );
  return proxy;
}

const userRpc = vi.fn<(name: string, args?: unknown) => Promise<Result>>();
const userFrom = vi.fn<(table: string) => unknown>();
const adminRpc = vi.fn<(name: string, args?: unknown) => Promise<Result>>();
const adminFrom = vi.fn<(table: string) => unknown>();
const createAdminClient = vi.fn(() => ({ rpc: adminRpc, from: adminFrom }));

vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn() }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
// The signed-in user's verified token: aal2 with an authenticator code from 30 seconds ago
// unless a test changes it (step-up, migration 20261212000100).
const claims: { value: Record<string, unknown> } = { value: {} };
const freshClaims = () => ({
  sub: "00000000-0000-4000-8000-0000000000aa",
  aal: "aal2",
  amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 30 }],
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: userRpc,
    from: userFrom,
    auth: { getClaims: async () => ({ data: { claims: claims.value }, error: null }) },
  }),
  getAuthenticatedUser: async () => ({ id: "00000000-0000-4000-8000-0000000000aa" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));
const liveSession = vi.fn(
  async () => ({ sessionId: "00000000-0000-4000-8000-0000000000e1", aal: "aal2" }) as unknown,
);
vi.mock("@/server/live-session", () => ({ getLiveSession: liveSession }));
vi.mock("@/lib/env/server", () => ({ serverEnv: () => ({}) }));
vi.mock("@/lib/env/public", () => ({ appUrl: () => "http://localhost:3000" }));
vi.mock("@/lib/encryption/vault", () => ({
  sealCredential: () => ({ keyVersion: 1, iv: "iv", authTag: "tag", ciphertext: "ct" }),
}));
const access = {
  ok: true,
  subscriptions: [{ subscriptionId: "s", displayName: "S", state: "Enabled" }],
};
const checkAzureAccess = vi.fn<(input: unknown, opts?: unknown) => Promise<unknown>>(
  async () => access,
);
vi.mock("@/server/azure-access", () => ({ checkAzureAccess }));
const CHECK = {
  inventory: { status: "available", checkedAt: "2026-12-07T12:00:00Z", source: "connection_check" },
  costs: {
    status: "missing_permission",
    checkedAt: "2026-12-07T12:00:00Z",
    source: "connection_check",
  },
};
vi.mock("@/lib/demo", () => ({ generateDemoDataset: () => ({}) }));
vi.mock("@/lib/demo/seed", () => ({
  buildDemoSeedRows: () => ({}),
  insertDemoSeed: async (db: { rpc: typeof adminRpc }) => {
    const { error } = await db.rpc("seed_demo_workspace");
    if (error) throw new Error("seed failed");
  },
}));

const CONN = "00000000-0000-4000-8000-0000000000c1";
const spInput = {
  clientId: "00000000-0000-4000-8000-0000000000b1",
  displayName: "Production",
  tenantId: "00000000-0000-4000-8000-0000000000d1",
  applicationId: "00000000-0000-4000-8000-0000000000e1",
  clientSecret: "TEST_ONLY_secret",
};

function scriptUserRpc(results: Record<string, Result>) {
  userRpc.mockImplementation(async (name) => results[name] ?? ok());
}

beforeEach(() => {
  vi.clearAllMocks();
  claims.value = freshClaims();
  userFrom.mockImplementation(() =>
    chain(
      ok({
        id: CONN,
        organization_id: "o",
        client_id: "c",
        provider: "azure",
        auth_method: "service_principal",
        external_tenant_id: "t",
        application_id: "a",
      }),
    ),
  );
});

describe("connection actions report the actual outcome (F-254)", () => {
  const LIST = [
    "record_connection_subscriptions",
    {
      p_connection_id: expect.any(String) as string,
      p_actor: "00000000-0000-4000-8000-0000000000aa",
      // Azure did not name a tenant: unknown, not the one of the connection.
      p_subscriptions: [{ id: "s", name: "S", state: "Enabled", tenant: null }],
    },
  ];
  /** Subscriptions of the connection that are monitored already. */
  const monitored = (rows: { id: string }[]) =>
    userFrom.mockImplementation((table) => {
      expect(table).toBe("cloud_subscriptions");
      return chain(ok(rows));
    });

  it("connect stores the credential through the transactional RPC only, then the list, and reads nothing", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    adminRpc.mockResolvedValue(ok());
    monitored([]);
    const res = await connectServicePrincipal(spInput);
    expect(res).toMatchObject({ ok: true, next: "choose", syncQueued: false });
    const calls = userRpc.mock.calls.map((c) => c[0]);
    expect(calls).toContain("create_service_principal_connection");
    // Nobody chose a subscription yet, so no synchronization is requested.
    expect(calls).not.toContain("request_sync");
    // The secret-key client writes only the list, for the connection that was just stored.
    expect(adminRpc.mock.calls).toEqual([LIST]);
    const created = userRpc.mock.calls.find((c) => c[0] === "create_service_principal_connection");
    expect(adminRpc.mock.calls[0]![1]).toMatchObject({
      p_connection_id: (created![1] as { p_id: string }).p_id,
    });
    expect(adminFrom).not.toHaveBeenCalled();
  });

  it("connect: no subscription returned is not a choice; the list is looked for later", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    checkAzureAccess.mockResolvedValueOnce({ ok: true, subscriptions: [] });
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    adminRpc.mockResolvedValue(ok());
    monitored([]);
    expect(await connectServicePrincipal(spInput)).toMatchObject({
      ok: true,
      next: "look",
      syncQueued: false,
    });
    expect(userRpc.mock.calls.map((c) => c[0])).not.toContain("request_sync");
  });

  it("connect: a list that could not be stored is read again by a job that reads only it", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    adminRpc.mockRejectedValue(new Error("offline"));
    monitored([]);
    expect(await connectServicePrincipal(spInput)).toMatchObject({
      ok: true,
      next: "look",
      syncQueued: true,
    });
    expect(userRpc.mock.calls.filter((c) => c[0] === "request_sync").map((c) => c[1])).toEqual([
      { p_connection_id: expect.any(String) as string, p_kind: "validate" },
    ]);
  });

  it("connect with startSync: false: not even that job; the next step has a button for it", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    adminRpc.mockRejectedValue(new Error("offline"));
    monitored([]);
    expect(await connectServicePrincipal({ ...spInput, startSync: false })).toMatchObject({
      ok: true,
      next: "look",
      syncQueued: false,
    });
    expect(userRpc.mock.calls.map((c) => c[0])).not.toContain("request_sync");
  });

  it("a connection that is monitored already goes on after its secret was replaced", async () => {
    const { replaceConnectionSecret } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_manage_connection: ok(true) });
    adminRpc.mockResolvedValue(ok());
    const connection = userFrom.getMockImplementation()!;
    userFrom.mockImplementation((table) =>
      table === "cloud_subscriptions" ? chain(ok([{ id: "row" }])) : connection(table),
    );
    expect(
      await replaceConnectionSecret({ connectionId: CONN, clientSecret: "TEST_ONLY_x" }),
    ).toMatchObject({ ok: true, next: "sync", syncQueued: true });
    expect(userRpc.mock.calls.filter((c) => c[0] === "request_sync").map((c) => c[1])).toEqual([
      { p_connection_id: CONN, p_kind: "full" },
    ]);
  });

  it("connect checks each capability and records it only after the transaction (G-02)", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    checkAzureAccess.mockResolvedValueOnce({ ...access, capabilities: CHECK });
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    adminRpc.mockResolvedValue(ok());
    const res = await connectServicePrincipal(spInput);
    expect(checkAzureAccess.mock.calls[0]![1]).toEqual({ probe: true });
    expect(res).toMatchObject({ ok: true, capabilities: CHECK });
    // The credential is still stored by the user's transactional RPC; the admin client only
    // records the check and the list, for the created connection and the signed-in actor.
    expect(userRpc.mock.calls.map((c) => c[0])).toContain("create_service_principal_connection");
    expect(adminRpc.mock.calls).toEqual([
      [
        "record_connection_check",
        {
          p_connection_id: expect.any(String),
          p_actor: "00000000-0000-4000-8000-0000000000aa",
          p_capabilities: CHECK,
        },
      ],
      LIST,
    ]);
    const created = userRpc.mock.calls.find((c) => c[0] === "create_service_principal_connection");
    expect((adminRpc.mock.calls[0]![1] as { p_connection_id: string }).p_connection_id).toBe(
      (created![1] as { p_id: string }).p_id,
    );
  });

  it("connect still succeeds when the capability check cannot be recorded (G-02)", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    checkAzureAccess.mockResolvedValueOnce({ ...access, capabilities: CHECK });
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    adminRpc.mockResolvedValue(fail("42501"));
    const res = await connectServicePrincipal(spInput);
    expect(res).toMatchObject({ ok: true, syncQueued: true, capabilities: CHECK });
  });

  it("connect records no capability check when the transaction fails (G-02)", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    checkAzureAccess.mockResolvedValueOnce({ ...access, capabilities: CHECK });
    scriptUserRpc({
      check_rate_limit: ok(true),
      can_create_connection: ok(true),
      create_service_principal_connection: fail("42501"),
    });
    await connectServicePrincipal(spInput);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("connect reports that nothing was saved when the transaction fails", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({
      check_rate_limit: ok(true),
      can_create_connection: ok(true),
      create_service_principal_connection: fail(),
    });
    const res = await connectServicePrincipal(spInput);
    expect(res).toMatchObject({ ok: false });
    expect(res.ok === false && res.error).toMatch(/Nothing was saved/);
  });

  it("connect reports a permission change during validation as a permission error", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({
      check_rate_limit: ok(true),
      can_create_connection: ok(true),
      create_service_principal_connection: fail("42501"),
    });
    const res = await connectServicePrincipal(spInput);
    expect(res).toMatchObject({ ok: false, field: "clientId" });
  });

  it("connect reports a failed request for a job", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({
      check_rate_limit: ok(true),
      can_create_connection: ok(true),
      request_sync: fail(),
    });
    const res = await connectServicePrincipal(spInput);
    expect(res).toMatchObject({ ok: true, syncQueued: false });
  });

  it("replacement failure says the previous credential is unchanged", async () => {
    const { replaceConnectionSecret } = await import("@/server/connection-actions");
    scriptUserRpc({
      check_rate_limit: ok(true),
      can_manage_connection: ok(true),
      replace_connection_credential: fail(),
    });
    const res = await replaceConnectionSecret({ connectionId: CONN, clientSecret: "TEST_ONLY_x" });
    expect(res.ok === false && res.error).toMatch(/previous credential is unchanged/);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("revocation failure is reported, success only after the transaction committed", async () => {
    const { revokeConnectionCredential } = await import("@/server/connection-actions");
    scriptUserRpc({ revoke_connection_access: fail() });
    expect(await revokeConnectionCredential(CONN)).toMatchObject({ ok: false });
    scriptUserRpc({ revoke_connection_access: fail("42501") });
    expect(await revokeConnectionCredential(CONN)).toEqual({
      ok: false,
      error: "You cannot change this connection.",
    });
    scriptUserRpc({ revoke_connection_access: ok() });
    expect(await revokeConnectionCredential(CONN)).toEqual({ ok: true });
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});

describe("connection actions need a recent authenticator code (step-up)", () => {
  const stale = () => ({
    sub: "00000000-0000-4000-8000-0000000000aa",
    aal: "aal2",
    amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 3600 }],
  });

  it("connect asks for a code before contacting Azure or the database", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    for (const value of [
      stale(),
      { ...freshClaims(), aal: "aal1" },
      { ...freshClaims(), amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }] },
    ]) {
      claims.value = value;
      expect(await connectServicePrincipal(spInput)).toMatchObject({ ok: false, stepUp: true });
    }
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(userRpc).not.toHaveBeenCalled();
  });

  it("replacing a secret asks for a code before validating it with Azure", async () => {
    const { replaceConnectionSecret } = await import("@/server/connection-actions");
    claims.value = stale();
    expect(
      await replaceConnectionSecret({ connectionId: CONN, clientSecret: "TEST_ONLY_x" }),
    ).toMatchObject({ ok: false, stepUp: true });
    expect(checkAzureAccess).not.toHaveBeenCalled();
  });

  it("passes the database's step-up refusal on, whatever the client-side claims said", async () => {
    const { connectServicePrincipal, revokeConnectionCredential, replaceConnectionSecret } =
      await import("@/server/connection-actions");
    const refused: Result = {
      data: null,
      error: { code: "42501", message: "mfa_step_up_required" },
    };
    scriptUserRpc({
      check_rate_limit: ok(true),
      can_create_connection: ok(true),
      can_manage_connection: ok(true),
      create_service_principal_connection: refused,
      replace_connection_credential: refused,
      revoke_connection_access: refused,
    });
    expect(await connectServicePrincipal(spInput)).toMatchObject({ ok: false, stepUp: true });
    expect(
      await replaceConnectionSecret({ connectionId: CONN, clientSecret: "TEST_ONLY_x" }),
    ).toMatchObject({ ok: false, stepUp: true });
    expect(await revokeConnectionCredential(CONN)).toMatchObject({ ok: false, stepUp: true });
  });
});

describe("demo workspace with an ended session (A06-003)", () => {
  it("writes no synthetic estate with the secret key when the session has ended", async () => {
    const { provisionDemoWorkspace } = await import("@/server/demo-workspace");
    userRpc.mockImplementation(async () => ok("00000000-0000-4000-8000-0000000000f1"));
    adminFrom.mockImplementation((table: string) => {
      if (table === "organization_members")
        return chain(ok({ role: "owner", organizations: { id: "x", is_demo: true } }));
      throw new Error(`unexpected table ${table}`);
    });
    liveSession.mockResolvedValueOnce(null);
    await expect(provisionDemoWorkspace()).rejects.toThrow(/session has ended/);
    expect(adminRpc).not.toHaveBeenCalled();
  });

  it("resets only through the user-scoped database function, never a secret-key delete", async () => {
    const { resetDemoWorkspace } = await import("@/server/demo-workspace");
    userRpc.mockImplementation(async (name: string) =>
      name === "reset_demo_workspace" ? { data: null, error: { code: "CL002" } } : ok(),
    );
    await expect(resetDemoWorkspace("00000000-0000-4000-8000-0000000000f1")).rejects.toThrow(
      "The demo workspace could not be reset.",
    );
    expect(userRpc).toHaveBeenCalledWith("reset_demo_workspace", {
      p_org: "00000000-0000-4000-8000-0000000000f1",
    });
    expect(adminFrom).not.toHaveBeenCalledWith("organizations");
  });
});

describe("demo provisioning never reports a clean failure it cannot verify (F-255)", () => {
  function scriptDemo(seed: Result, cleanup: Result) {
    userRpc.mockImplementation(async () => ok("00000000-0000-4000-8000-0000000000f1"));
    adminRpc.mockImplementation(async () => seed);
    adminFrom.mockImplementation((table: string) => {
      if (table === "organization_members")
        return chain(ok({ role: "owner", organizations: { id: "x", is_demo: true } }));
      if (table === "environments") return chain(ok([]));
      if (table === "organizations") return chain(cleanup);
      throw new Error(`unexpected table ${table}`);
    });
  }

  it("a seeding failure with verified cleanup reports a plain failure", async () => {
    const { provisionDemoWorkspace } = await import("@/server/demo-workspace");
    scriptDemo(fail(), ok([{ id: "x" }]));
    await expect(provisionDemoWorkspace()).rejects.toThrow(
      "The demo workspace could not be created.",
    );
  });

  it.each([
    ["an error", fail()],
    ["zero rows", ok([])],
  ])("a cleanup returning %s is surfaced, not hidden", async (_name, cleanup) => {
    const { provisionDemoWorkspace } = await import("@/server/demo-workspace");
    scriptDemo(fail(), cleanup);
    await expect(provisionDemoWorkspace()).rejects.toThrow(/empty demo workspace was left behind/);
  });

  it("a cleanup that throws is contained and nothing of it is logged (F-240)", async () => {
    const { provisionDemoWorkspace } = await import("@/server/demo-workspace");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    userRpc.mockImplementation(async () => ok("00000000-0000-4000-8000-0000000000f1"));
    adminRpc.mockImplementation(async () => fail());
    adminFrom.mockImplementation((table: string) => {
      if (table === "organization_members")
        return chain(ok({ role: "owner", organizations: { id: "x", is_demo: true } }));
      if (table === "environments") return chain(ok([]));
      if (table === "organizations")
        return {
          delete: () => ({
            eq: () => ({
              eq: () => ({
                select: () => Promise.reject(new Error("TEST_ONLY_CANARY cleanup")),
              }),
            }),
          }),
        };
      throw new Error(`unexpected table ${table}`);
    });
    const err = (await provisionDemoWorkspace().catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/empty demo workspace was left behind/);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("TEST_ONLY_CANARY");
    errors.mockRestore();
  });

  it("success returns the organization", async () => {
    const { provisionDemoWorkspace } = await import("@/server/demo-workspace");
    scriptDemo(ok(), ok([]));
    await expect(provisionDemoWorkspace()).resolves.toEqual({
      organizationId: "00000000-0000-4000-8000-0000000000f1",
    });
  });
});

describe("Azure-contacting actions with an ended session (A08-NV-3)", () => {
  it("connect contacts neither Azure nor the database writes once the session has ended", async () => {
    const { connectServicePrincipal } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_create_connection: ok(true) });
    liveSession.mockResolvedValueOnce(null);
    const res = await connectServicePrincipal(spInput);
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/session has ended/) });
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(userRpc.mock.calls.map((c) => c[0])).not.toContain(
      "create_service_principal_connection",
    );
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("secret replacement does not contact Azure once the session has ended", async () => {
    const { replaceConnectionSecret } = await import("@/server/connection-actions");
    scriptUserRpc({ check_rate_limit: ok(true), can_manage_connection: ok(true) });
    liveSession.mockResolvedValueOnce(null);
    const res = await replaceConnectionSecret({ connectionId: CONN, clientSecret: "TEST_ONLY_x" });
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/session has ended/) });
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(userRpc.mock.calls.map((c) => c[0])).not.toContain("replace_connection_credential");
  });
});
