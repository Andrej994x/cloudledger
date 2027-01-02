import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_MESSAGE } from "@/lib/domain/sign-in";
import type { SharedApplicationInput, StoredApplicationInput } from "@/lib/validation/connections";

/**
 * One App Registration for Azure and Microsoft Graph (GR-11, plan 3.9): what is checked before
 * Microsoft is asked, what is stored when only one service answers, and that a secret is replaced
 * for both or for neither. Microsoft and the database are scripted; the database functions are
 * covered by pgTAP 036 and by tests/integration/shared-application.test.ts.
 */
type Result = { data: unknown; error: { code?: string; message?: string } | null };
type Row = Record<string, unknown>;
const ok = (data: unknown = null): Result => ({ data, error: null });
const refused = (code: string): Result => ({ data: null, error: { code, message: "x" } });

const CLIENT = "00000000-0000-4000-8000-0000000000b1";
const TENANT = "00000000-0000-4000-8000-0000000000d1";
const APP = "00000000-0000-4000-8000-0000000000e1";
const AZURE = "00000000-0000-4000-8000-0000000000c1";
const GRAPH = "00000000-0000-4000-8000-0000000000c2";
const SECRET = "TEST_ONLY_secret";
const STORED = "TEST_ONLY_stored";

const rpc = vi.fn<(name: string, args?: Row) => Promise<Result>>();
let answers: Record<string, Result>;
let connections: Row[];
let connectionsFail = false;
const from = (table: string) => {
  let one = false;
  let id: unknown;
  const result = () =>
    table === "clients"
      ? ok({ id: CLIENT, organization_id: "org" })
      : table === "organization_members"
        ? ok({ client_access: "all" })
        : connectionsFail
          ? refused("57014")
          : ok(one ? (connections.find((c) => c.id === id) ?? null) : connections);
  const proxy: unknown = new Proxy(
    {},
    {
      get: (_t, prop) =>
        prop === "then"
          ? (resolve: (v: Result) => unknown) => Promise.resolve(result()).then(resolve)
          : (...a: unknown[]) => {
              if (prop === "maybeSingle" || prop === "single") one = true;
              if (prop === "eq" && a[0] === "id") id = a[1];
              return proxy;
            },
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
const live = vi.fn(async () => ({ sessionId: "session" }) as unknown);
vi.mock("@/server/live-session", () => ({ getLiveSession: live }));
const loadShareableCredential = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/encryption/vault", () => ({
  loadShareableCredential,
  // The connection id is part of the seal, so two copies are never the same envelope.
  sealCredential: (id: string, c: { clientSecret: string }) => ({
    keyVersion: 1,
    iv: "iv",
    authTag: "tag",
    ciphertext: `sealed:${id}:${c.clientSecret === STORED ? "stored" : "entered"}`,
  }),
}));
const PERMISSIONS = {
  result: "read_only",
  checkedAt: "2026-12-25T10:00:00Z",
  write: [] as string[],
  extraRead: [],
  unclear: [],
  missing: [],
};
const AZURE_OK = { ok: true, subscriptions: [{ id: "s1" }, { id: "s2" }], capabilities: {} };
const GRAPH_OK = { ok: true, sources: {}, permissions: PERMISSIONS };
const NO_CONSENT = {
  ok: false,
  reason: "permission",
  signIn: "accepted",
  message: "Microsoft refused every list.",
};
const NO_AZURE = {
  ok: false,
  reason: "unavailable",
  signIn: "accepted",
  message: "Azure did not respond in time",
};
const REJECTED = {
  ok: false,
  reason: "secret",
  signIn: "rejected",
  message: SIGN_IN_MESSAGE.secret_rejected,
};
const UNREACHABLE = {
  ok: false,
  reason: "unavailable",
  signIn: "unknown",
  message: SIGN_IN_MESSAGE.unreachable,
};
const WRITES = { ...PERMISSIONS, result: "write", write: ["User.ReadWrite.All"] };
const WRITE = {
  ok: false,
  reason: "permission",
  signIn: "accepted",
  message: "User.ReadWrite.All allows changes.",
  permissions: WRITES,
};
const checkAzureAccess = vi.fn<(...a: unknown[]) => Promise<unknown>>();
const checkGraphAccess = vi.fn<(...a: unknown[]) => Promise<unknown>>();
const recordGraphCheck = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
const recordPermissionCheck = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
const recordConnectionCheck = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/server/azure-access", () => ({ checkAzureAccess }));
vi.mock("@/server/graph-access", () => ({
  checkGraphAccess,
  recordGraphCheck,
  recordPermissionCheck,
}));
/** What follows for Azure: a new connection waits for the choice of its subscriptions. */
const afterAzureCheck = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock("@/server/connection-check", () => ({ recordConnectionCheck, afterAzureCheck }));

const { connectSharedApplication, connectWithStoredApplication, replaceSharedSecret } =
  await import("@/server/shared-application-actions");

const input: SharedApplicationInput = {
  clientId: CLIENT,
  displayName: "Contoso",
  tenantId: TENANT,
  applicationId: APP,
  clientSecret: SECRET,
  wholeTenant: true,
  sharedIdentity: true,
};
const row = (id: string, provider: string, more: Row = {}): Row => ({
  id,
  credential_updated_at: `at:${id}`,
  organization_id: "org",
  client_id: CLIENT,
  provider,
  auth_method: "service_principal",
  external_tenant_id: TENANT,
  application_id: APP,
  status: "active",
  permission_check: null,
  ...more,
});
const add = (more: Partial<StoredApplicationInput> = {}) =>
  connectWithStoredApplication({
    sourceId: AZURE,
    displayName: "Contoso Entra ID",
    sharedIdentity: true,
    wholeTenant: true,
    ...more,
  });
const replace = (connectionId = AZURE) =>
  replaceSharedSecret({ connectionId, clientSecret: SECRET, secretExpiresOn: "2027-06-01" });
const called = (name: string) => rpc.mock.calls.filter(([n]) => n === name).map(([, a]) => a!);
const stored = () =>
  [
    "create_service_principal_connection",
    "create_graph_connection",
    "connect_shared_application",
    "replace_connection_credential",
    "replace_shared_credential",
  ].filter((n) => called(n).length > 0);
const synced = () => called("request_sync").length;

beforeEach(() => {
  vi.clearAllMocks();
  mfa.recent = true;
  live.mockResolvedValue({ sessionId: "session" });
  connections = [];
  connectionsFail = false;
  answers = {
    check_rate_limit: ok(true),
    can_create_connection: ok(true),
    can_manage_connection: ok(true),
    connect_shared_application: ok(GRAPH),
  };
  rpc.mockImplementation(async (name) => answers[name] ?? ok());
  // After a new application was stored it is read back; that must be the secret that was checked.
  loadShareableCredential.mockImplementation(async () => ({
    ok: true,
    revision: 7,
    clientSecret: called("create_service_principal_connection").length > 0 ? SECRET : STORED,
  }));
  checkAzureAccess.mockResolvedValue(AZURE_OK);
  checkGraphAccess.mockResolvedValue(GRAPH_OK);
  afterAzureCheck.mockResolvedValue({ next: "choose", syncQueued: false });
});

describe("one new application for both", () => {
  it("connects two with two sealed copies; Graph is read, Azure waits for its subscriptions", async () => {
    const res = await connectSharedApplication(input);
    expect(res).toMatchObject({
      ok: true,
      azure: { connected: true, subscriptions: 2, next: "choose", syncQueued: false },
      graph: { connected: true, connectionId: GRAPH, syncQueued: true },
    });
    expect(stored()).toEqual(["create_service_principal_connection", "connect_shared_application"]);
    const [first] = called("create_service_principal_connection");
    const [second] = called("connect_shared_application");
    expect(second).toMatchObject({ p_source: first!.p_id, p_source_revision: 7 });
    expect(second!.p_id).not.toBe(first!.p_id);
    expect(second!.p_ciphertext).not.toBe(first!.p_ciphertext);
    expect(called("request_sync")).toEqual([expect.objectContaining({ p_connection_id: GRAPH })]);
    expect(afterAzureCheck.mock.calls.map((c) => c.slice(1))).toEqual([
      [first!.p_id, expect.any(String), AZURE_OK.subscriptions, true],
    ]);
    expect(JSON.stringify([rpc.mock.calls, res])).not.toContain("TEST_ONLY");
  });

  it("startSync: false stores the same and queues nothing: the wizard starts it at its end", async () => {
    const res = await connectSharedApplication({ ...input, startSync: false });
    expect(res).toMatchObject({
      ok: true,
      azure: { connected: true, syncQueued: false },
      graph: { connected: true, connectionId: GRAPH, syncQueued: false },
    });
    expect(stored()).toEqual(["create_service_principal_connection", "connect_shared_application"]);
    expect(synced()).toBe(0);
    expect(afterAzureCheck.mock.calls[0]![4]).toBe(false);
  });

  it.each([
    ["Graph has no consent", AZURE_OK, NO_CONSENT, "azure", "graph", "missing_access", 0],
    ["Azure does not answer", NO_AZURE, GRAPH_OK, "graph", "azure", "temporary", 1],
  ] as const)(
    "%s: the other service is connected alone",
    async (_n, az, gr, connected, missing, state, jobs) => {
      checkAzureAccess.mockResolvedValue(az);
      checkGraphAccess.mockResolvedValue(gr);
      const res = await connectSharedApplication(input);
      if (!res.ok) throw new Error(res.error);
      expect(res[connected].connected).toBe(true);
      expect(res[missing]).toMatchObject({ connected: false, health: { state } });
      expect(stored()).toHaveLength(1);
      expect(synced()).toBe(jobs);
    },
  );

  it("a permission that allows changes connects neither (GR-10)", async () => {
    checkGraphAccess.mockResolvedValue(WRITE);
    const res = await connectSharedApplication(input);
    expect(res).toMatchObject({ ok: false, health: { graph: { state: "refused" } } });
    expect(stored()).toEqual([]);
  });

  it("a rejected secret connects neither and names both answers", async () => {
    checkAzureAccess.mockResolvedValue(REJECTED);
    checkGraphAccess.mockResolvedValue(REJECTED);
    expect(await connectSharedApplication(input)).toMatchObject({
      ok: false,
      field: "clientSecret",
      health: { azure: { state: "sign_in_failed" }, graph: { state: "sign_in_failed" } },
    });
    expect(stored()).toEqual([]);
  });

  it("a secret replaced since the check is not used for Microsoft Graph (CX-Y-02)", async () => {
    loadShareableCredential.mockResolvedValue({ ok: true, revision: 8, clientSecret: STORED });
    const res = await connectSharedApplication(input);
    expect(res).toMatchObject({
      ok: true,
      azure: { connected: true },
      graph: { connected: false },
    });
    expect(JSON.stringify(res)).toMatch(/replaced meanwhile/);
    expect(called("connect_shared_application")).toEqual([]);
    expect(recordGraphCheck).not.toHaveBeenCalled();
  });

  it("the second connection failing leaves the first one connected", async () => {
    answers.connect_shared_application = refused("CLG02");
    const res = await connectSharedApplication(input);
    expect(res).toMatchObject({
      ok: true,
      azure: { connected: true },
      graph: { connected: false, error: expect.stringContaining("changed meanwhile") as string },
    });
    expect(recordGraphCheck).not.toHaveBeenCalled();
  });

  it.each([
    ["no recent authenticator code", () => (mfa.recent = false)],
    ["an ended session", () => live.mockResolvedValue(null)],
    ["the rate limit", () => (answers.check_rate_limit = ok(false))],
    ["a client the caller cannot manage", () => (answers.can_create_connection = ok(false))],
    ["connections that cannot be read", () => (connectionsFail = true)],
  ])("%s stops before Microsoft is contacted", async (_what, arrange) => {
    arrange();
    expect((await connectSharedApplication(input)).ok).toBe(false);
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it.each(["wholeTenant", "sharedIdentity"] as const)("nothing without %s", async (field) => {
    const res = await connectSharedApplication({
      ...input,
      [field]: undefined,
    } as unknown as SharedApplicationInput);
    expect(res).toMatchObject({ ok: false, field });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an application that is connected already is chosen, not entered again", async () => {
    connections = [row(AZURE, "azure")];
    const active = await connectSharedApplication(input);
    expect(active).toMatchObject({ ok: false, field: "applicationId" });
    expect((active as { error: string }).error).toMatch(/Go back to the first step/);
    connections = [row(AZURE, "azure", { status: "disabled" })];
    const off = await connectSharedApplication(input);
    expect((off as { error: string }).error).toMatch(/Replace its secret on the connections page/);
    expect(checkAzureAccess).not.toHaveBeenCalled();
  });
});

describe("adding a service to a connected application", () => {
  it.each([
    [
      "secret_expired",
      /^The stored client secret has expired .*Replace the secret of the Azure connection first, then add/,
    ],
    [
      "secret_rejected",
      /^Microsoft Entra ID rejected the stored client secret\. Replace the secret of the Azure/,
    ],
    ["credential_rejected", /The Azure connection is unchanged\. Possible cause: the secret/],
    ["application_disabled", /disabled .*The Azure connection is unchanged\.$/],
    ["application_not_found", /does not exist .*The Azure connection is unchanged\.$/],
    ["tenant_not_found", /The Azure connection is unchanged\.$/],
  ] as const)("%s: a new secret is advised only when it is the reason", async (reason, text) => {
    connections = [row(AZURE, "azure")];
    checkGraphAccess.mockResolvedValue({
      ok: false,
      reason: "other",
      signIn: "rejected",
      message: SIGN_IN_MESSAGE[reason],
    });
    const res = await add();
    expect(res).toMatchObject({ ok: false, health: { graph: { state: "sign_in_failed" } } });
    expect((res as { error: string }).error).toMatch(text);
    // Nothing is entered in this form: no text may send the person "here" with a secret.
    expect(JSON.stringify(res)).not.toMatch(/replace it here|Enter the secret/);
    expect(stored()).toEqual([]);
  });

  it("Graph is added to Azure with the stored secret; Azure is not touched", async () => {
    connections = [row(AZURE, "azure")];
    const res = await add();
    expect(res).toMatchObject({ ok: true, graph: { connected: true, connectionId: GRAPH } });
    expect(res).not.toHaveProperty("azure");
    expect(checkGraphAccess).toHaveBeenCalledWith({
      tenantId: TENANT,
      clientId: APP,
      clientSecret: STORED,
    });
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(loadShareableCredential).toHaveBeenCalledWith(AZURE, expect.any(String), "session");
    expect(stored()).toEqual(["connect_shared_application"]);
    expect(called("request_sync")).toHaveLength(1);
    expect(JSON.stringify([rpc.mock.calls, res])).not.toContain("TEST_ONLY");
  });

  it("startSync: false adds Graph without queueing its first read", async () => {
    connections = [row(AZURE, "azure")];
    expect(await add({ startSync: false })).toMatchObject({
      ok: true,
      graph: { connected: true, syncQueued: false },
    });
    expect(stored()).toEqual(["connect_shared_application"]);
    expect(synced()).toBe(0);
  });

  it("Azure is added to Graph", async () => {
    connections = [row(GRAPH, "microsoft_graph", { permission_check: PERMISSIONS })];
    answers.connect_shared_application = ok(AZURE);
    const res = await add({ sourceId: GRAPH, wholeTenant: false });
    expect(res).toMatchObject({ ok: true, azure: { connected: true, subscriptions: 2 } });
    expect(checkGraphAccess).not.toHaveBeenCalled();
  });

  it("Azure is not added to an application known to have a write permission (GR-10)", async () => {
    connections = [row(GRAPH, "microsoft_graph", { permission_check: WRITES })];
    const res = await add({ sourceId: GRAPH });
    expect((res as { error: string }).error).toContain("User.ReadWrite.All");
    expect(loadShareableCredential).not.toHaveBeenCalled();
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it("missing consent is refused for Graph only and says that Azure is unchanged", async () => {
    connections = [row(AZURE, "azure")];
    checkGraphAccess.mockResolvedValue(NO_CONSENT);
    const res = await add();
    expect(res).toMatchObject({ ok: false, health: { graph: { state: "missing_access" } } });
    expect((res as { error: string }).error).toMatch(/The Azure connection is unchanged/);
    expect(stored()).toEqual([]);
    expect(synced()).toBe(0);
  });

  it("a disconnected partner is resumed with its own id", async () => {
    connections = [row(AZURE, "azure"), row(GRAPH, "microsoft_graph", { status: "disabled" })];
    expect((await add()).ok).toBe(true);
    expect(called("connect_shared_application")[0]).toMatchObject({ p_id: GRAPH });
  });

  it("an earlier write finding is not lifted by a check that could not be made", async () => {
    connections = [
      row(AZURE, "azure"),
      row(GRAPH, "microsoft_graph", { status: "disabled", permission_check: WRITES }),
    ];
    checkGraphAccess.mockResolvedValue({
      ...GRAPH_OK,
      permissions: { ...PERMISSIONS, result: "not_checked" },
    });
    expect((await add()).ok).toBe(false);
    expect(stored()).toEqual([]);
  });

  it("asks for the whole tenant, and refuses what is connected already", async () => {
    connections = [row(AZURE, "azure")];
    expect(await add({ wholeTenant: false })).toMatchObject({ ok: false, field: "wholeTenant" });
    connections = [row(AZURE, "azure"), row(GRAPH, "microsoft_graph")];
    expect((await add()).ok).toBe(false);
    connections = [row(AZURE, "azure", { auth_method: "multi_tenant_consent" })];
    expect(await add()).toMatchObject({ ok: false, field: "sourceId" });
    expect(loadShareableCredential).not.toHaveBeenCalled();
  });

  it.each([
    ["session", /session has ended/],
    ["not_allowed", /cannot change this connection/],
    ["none", /holds no secret/],
    ["unreadable", /could not be read/],
  ])("a stored secret that is not released (%s) stops it", async (reason, text) => {
    connections = [row(AZURE, "azure")];
    loadShareableCredential.mockResolvedValue({ ok: false, reason });
    expect((await add()) as { error: string }).toMatchObject({
      ok: false,
      error: expect.stringMatching(text) as string,
    });
    expect(checkGraphAccess).not.toHaveBeenCalled();
  });
});

describe("replacing the shared secret", () => {
  beforeEach(() => {
    connections = [row(AZURE, "azure"), row(GRAPH, "microsoft_graph")];
  });

  it.each([AZURE, GRAPH])("changes both in one call, started from %s", async (id) => {
    expect(await replace(id)).toMatchObject({
      ok: true,
      azure: { problem: null },
      graph: { problem: null },
    });
    expect(stored()).toEqual(["replace_shared_credential"]);
    const [args] = called("replace_shared_credential");
    expect([args!.p_connection_id, args!.p_other_id].sort()).toEqual([AZURE, GRAPH]);
    expect(args!.p_ciphertext).not.toBe(args!.p_other_ciphertext);
    // The stored secrets it replaces are named as they were read before the check (CX-X-03).
    const at: Record<string, string> = { [AZURE]: `at:${AZURE}`, [GRAPH]: `at:${GRAPH}` };
    expect(args!.p_updated_at).toBe(at[args!.p_connection_id as string]);
    expect(args!.p_other_updated_at).toBe(at[args!.p_other_id as string]);
    expect(synced()).toBe(1);
    expect(afterAzureCheck).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      AZURE,
      expect.any(String),
      AZURE_OK.subscriptions,
    );
  });

  it("Azure is synchronized only if a subscription was chosen before", async () => {
    expect(await replace()).toMatchObject({ azure: { next: "choose", syncQueued: false } });
    afterAzureCheck.mockResolvedValue({ next: "sync", syncQueued: true });
    expect(await replace()).toMatchObject({ azure: { next: "sync", syncQueued: true } });
  });

  it.each([
    ["Azure rejects it", REJECTED, GRAPH_OK],
    ["Graph rejects it", AZURE_OK, REJECTED],
    ["neither can be reached", UNREACHABLE, UNREACHABLE],
  ])("%s: both keep the previous secret", async (_n, az, gr) => {
    checkAzureAccess.mockResolvedValue(az);
    checkGraphAccess.mockResolvedValue(gr);
    const res = await replace();
    expect((res as { error: string }).error).toContain("unchanged for both");
    // Each service that did not accept it has its own answer; no field is blamed (CX-Y-03).
    const health = (res as { health: object }).health;
    expect(Object.keys(health)).toEqual([...(az.ok ? [] : ["azure"]), ...(gr.ok ? [] : ["graph"])]);
    expect(res).not.toHaveProperty("field");
    expect(stored()).toEqual([]);
    expect(synced()).toBe(0);
  });

  it.each([
    ["Graph lacks consent", AZURE_OK, NO_CONSENT, "graph", "missing_access"],
    ["Graph cannot be reached", AZURE_OK, UNREACHABLE, "graph", "temporary"],
    ["Azure does not answer", NO_AZURE, GRAPH_OK, "azure", "temporary"],
  ] as const)("%s: both get the new secret and it is said", async (_n, az, gr, side, state) => {
    checkAzureAccess.mockResolvedValue(az);
    checkGraphAccess.mockResolvedValue(gr);
    const res = await replace();
    if (!res.ok) throw new Error(res.error);
    expect(res[side].problem).toMatchObject({ state });
    expect(res[side === "azure" ? "graph" : "azure"].problem).toBeNull();
    expect(stored()).toEqual(["replace_shared_credential"]);
  });

  it("a write permission found now is remembered on Graph; Azure gets the secret", async () => {
    checkGraphAccess.mockResolvedValue(WRITE);
    const res = await replace();
    expect(res).toMatchObject({ ok: true, graph: { problem: { state: "refused" } } });
    expect(recordPermissionCheck).toHaveBeenCalledWith(GRAPH, expect.any(String), WRITES);
    expect(recordGraphCheck).not.toHaveBeenCalled();
  });

  it("a partner that was disconnected meanwhile is not switched on", async () => {
    connections = [row(AZURE, "azure"), row(GRAPH, "microsoft_graph", { status: "disabled" })];
    expect((await replace()).ok).toBe(false);
    connections = [row(AZURE, "azure"), row(GRAPH, "microsoft_graph")];
    answers.replace_shared_credential = refused("CLG02");
    const res = await replace();
    expect((res as { error: string }).error).toMatch(/Nothing was changed/);
    expect(synced()).toBe(0);
  });
});
