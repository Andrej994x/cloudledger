import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Identity from "@/server/azure-identity";

type IdentityModule = typeof Identity;

/**
 * F-155 regression tests for the consent route handlers. Microsoft, the database and the
 * session are scripted; the transactional rules (one use, actor re-check, verified tenant,
 * scope) are covered against the real database in tests/integration/consent-binding.test.ts.
 */

type Result = { data: unknown; error: { code?: string } | null };
const ok = (data: unknown = null): Result => ({ data, error: null });

const USER = "00000000-0000-4000-8000-0000000000aa";
const CONN = "00000000-0000-4000-8000-0000000000c1";
const VERIFIED = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
const VICTIM = "cccccccc-1111-4222-8333-dddddddddddd";
const STATE = "S".repeat(43);
const VERIFIER = "V".repeat(43);
const hash = (v: string) => createHash("sha256").update(v).digest("hex");

const jar = { value: undefined as string | undefined, set: vi.fn(), delete: vi.fn() };
const SESSION = "00000000-0000-4000-8000-0000000000e1";
/** `aal` is the token's claim; `live`/`sessionAal` are what the database reports. */
const signedIn = {
  id: USER as string | null,
  aal: "aal2",
  live: true,
  sessionAal: null as string | null,
};
const adminRpc = vi.fn<(name: string, args?: unknown) => Result>();
const userRpc = vi.fn<(name: string, args?: unknown) => Promise<Result>>(async (name) =>
  name === "current_session"
    ? signedIn.id && signedIn.live
      ? ok({ session_id: SESSION, aal: signedIn.sessionAal ?? signedIn.aal })
      : signedIn.id
        ? { data: null, error: { code: "PGRST301" } }
        : ok()
    : ok(),
);
const deleted: string[] = [];
/** Subscriptions of the connection that are monitored already. */
let monitored: { id: string }[] = [];
const checkAzureAccess = vi.fn();
const redeemCode = vi.fn();
const verifyIdToken = vi.fn();
const readableSubscriptions = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (jar.value === undefined ? undefined : { value: jar.value }),
    set: jar.set,
    delete: jar.delete,
  }),
}));
vi.mock("@/lib/env/public", () => ({ appUrl: () => "http://localhost:3000" }));
vi.mock("@/lib/env/server", () => ({
  serverEnv: () => ({
    AZURE_MULTITENANT_CLIENT_ID: "0f0f0f0f-1111-4222-8333-444444444444",
    AZURE_MULTITENANT_CLIENT_SECRET: "TEST_ONLY_secret",
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getClaims: async () => ({
        data: signedIn.id ? { claims: { sub: signedIn.id, aal: signedIn.aal } } : null,
        error: null,
      }),
    },
    rpc: (name: string, args?: unknown) => {
      const p = userRpc(name, args);
      return Object.assign(p, { maybeSingle: () => p });
    },
    from: () => ({
      select: () => {
        const query = { eq: () => query, limit: async () => ok(monitored) };
        return query;
      },
      delete: () => ({
        eq: async (_c: string, id: string) => {
          deleted.push(id);
          return ok();
        },
      }),
    }),
  }),
  getAuthenticatedUser: async () => (signedIn.id ? { id: signedIn.id } : null),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (name: string, args: unknown) => {
      const result = adminRpc(name, args) ?? ok();
      const p = Promise.resolve(result);
      return Object.assign(p, { maybeSingle: () => p });
    },
  }),
}));
vi.mock("@/server/azure-access", () => ({ checkAzureAccess }));
vi.mock("@/server/azure-identity", async (importOriginal) => ({
  ...(await importOriginal<IdentityModule>()),
  redeemCode,
  verifyIdToken,
  readableSubscriptions,
}));

const { GET: signin } = await import("@/app/api/azure/consent/signin/route");
const { GET: callback } = await import("@/app/api/azure/consent/callback/route");

const req = (path: string, query: Record<string, string>) =>
  new NextRequest(`http://localhost:3000${path}?${new URLSearchParams(query)}`);
const location = (res: Response) => res.headers.get("location") ?? "";
const called = (name: string) => adminRpc.mock.calls.filter(([n]) => n === name);
/** User-scoped calls other than the live-session check (i.e. sync requests). */
const syncRequests = () => userRpc.mock.calls.filter(([n]) => n !== "current_session");

function transaction(phase: "sign_in" | "consent" | null, tenant: string | null = VERIFIED) {
  adminRpc.mockImplementation((name) => {
    if (name === "azure_consent_lookup")
      return ok(
        phase
          ? {
              connection_id: CONN,
              phase,
              nonce_hash: hash("nonce"),
              tenant_id: phase === "consent" ? tenant : null,
            }
          : null,
      );
    if (name === "complete_consent_connection")
      return ok({ connection_id: CONN, tenant_id: tenant });
    return ok();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  deleted.length = 0;
  signedIn.id = USER;
  signedIn.aal = "aal2";
  signedIn.live = true;
  signedIn.sessionAal = null;
  jar.value = undefined;
  checkAzureAccess.mockResolvedValue({
    ok: true,
    subscriptions: [{ subscriptionId: "s1", displayName: "S1", state: "Enabled" }],
  });
  redeemCode.mockResolvedValue({ idToken: "id", accessToken: "TEST_ONLY_delegated" });
  verifyIdToken.mockResolvedValue({ tenantId: VERIFIED, subject: "oid-1" });
  readableSubscriptions.mockResolvedValue(["s1", "s2"]);
});

describe("F-155 step 2: /api/azure/consent/signin", () => {
  const cookie = (extra: object = {}) =>
    (jar.value = JSON.stringify({ state: STATE, userId: USER, verifier: VERIFIER, ...extra }));

  it("records the tenant from the verified ID token and sends admin consent there", async () => {
    cookie();
    transaction("sign_in");
    // A `tenant` parameter in the sign-in response is ignored entirely.
    const res = await signin(
      req("/api/azure/consent/signin", { state: STATE, code: "c", tenant: VICTIM }),
    );
    expect(verifyIdToken).toHaveBeenCalledWith(
      "id",
      expect.objectContaining({ nonceHash: hash("nonce") }),
    );
    expect(readableSubscriptions).toHaveBeenCalledWith("TEST_ONLY_delegated", VERIFIED);
    const [args] = called("azure_consent_verified").map(([, a]) => a as Record<string, unknown>);
    expect(args).toMatchObject({
      p_state_hash: hash(STATE),
      p_actor: USER,
      p_tenant_id: VERIFIED,
      p_subject: "oid-1",
      p_subscription_ids: ["s1", "s2"],
    });
    const target = new URL(location(res));
    expect(target.origin + target.pathname).toBe(
      `https://login.microsoftonline.com/${VERIFIED}/v2.0/adminconsent`,
    );
    const next = target.searchParams.get("state")!;
    expect(args!.p_next_state_hash).toBe(hash(next));
    expect(JSON.parse(jar.set.mock.calls[0]![1] as string)).toEqual({ state: next, userId: USER });
    expect(location(res)).not.toContain(VICTIM);
  });

  it("rejects a mismatched state, a tampered cookie and a missing verifier", async () => {
    transaction("sign_in");
    cookie();
    expect(
      location(
        await signin(req("/api/azure/consent/signin", { state: "x".repeat(43), code: "c" })),
      ),
    ).toContain("consent=invalid");
    jar.value = "{not json";
    expect(
      location(await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }))),
    ).toContain("consent=invalid");
    jar.value = JSON.stringify({ state: STATE, userId: USER });
    expect(
      location(await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }))),
    ).toContain("consent=invalid");
    expect(redeemCode).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });

  it("sends a different signed-in user to sign in again", async () => {
    cookie();
    transaction("sign_in");
    signedIn.id = "00000000-0000-4000-8000-0000000000bb";
    expect(
      location(await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }))),
    ).toContain("/login");
    expect(called("azure_consent_lookup")).toHaveLength(0);
  });

  it("requires two-step verification before acting for the user with the secret key", async () => {
    cookie();
    transaction("sign_in");
    signedIn.aal = "aal1";
    expect(
      location(await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }))),
    ).toContain("/mfa?next=");
    expect(called("azure_consent_lookup")).toHaveLength(0);
    expect(redeemCode).not.toHaveBeenCalled();
  });

  it("rejects a replayed response (no live transaction) without side effects", async () => {
    cookie();
    transaction(null);
    expect(
      location(await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }))),
    ).toContain("consent=invalid");
    expect(redeemCode).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });

  it("discards the connection when sign-in is denied or cannot be verified", async () => {
    cookie();
    transaction("sign_in");
    expect(
      location(
        await signin(req("/api/azure/consent/signin", { state: STATE, error: "access_denied" })),
      ),
    ).toContain("consent=denied");
    const { ConsentIdentityError } = await import("@/server/azure-identity");
    for (const [reason, shown] of [
      ["invalid_token", "unverified"],
      ["personal_account", "personal_account"],
      ["no_access", "no_access"],
    ] as const) {
      cookie();
      // no_access comes from the user's own subscription read, the others from the token.
      if (reason === "no_access")
        readableSubscriptions.mockRejectedValueOnce(new ConsentIdentityError(reason));
      else verifyIdToken.mockRejectedValueOnce(new ConsentIdentityError(reason));
      const res = await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }));
      expect(location(res)).toContain(`consent=${shown}`);
    }
    expect(called("azure_consent_verified")).toHaveLength(0);
    expect(deleted.every((id) => id === CONN)).toBe(true);
    expect(deleted.length).toBe(4);
  });

  it("leaves a concurrently completed transaction alone", async () => {
    cookie();
    transaction("sign_in");
    adminRpc.mockImplementation((name) =>
      name === "azure_consent_verified"
        ? { data: null, error: { code: "22023" } }
        : ok({ connection_id: CONN, phase: "sign_in", nonce_hash: hash("nonce"), tenant_id: null }),
    );
    expect(
      location(await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }))),
    ).toContain("consent=invalid");
    expect(deleted).toEqual([]);
  });
});

describe("A06-001: only the live session that started the flow continues it", () => {
  const cookie = (verifier = true) =>
    (jar.value = JSON.stringify({
      state: STATE,
      userId: USER,
      ...(verifier ? { verifier: VERIFIER } : {}),
    }));

  for (const [name, route, path, phase] of [
    ["signin", () => signin, "/api/azure/consent/signin", "sign_in"],
    ["callback", () => callback, "/api/azure/consent/callback", "consent"],
  ] as const) {
    it(`${name}: an ended session (token still valid) does no secret-key work`, async () => {
      cookie(name === "signin");
      transaction(phase);
      signedIn.live = false;
      const res = await route()(
        req(path, { state: STATE, code: "c", tenant: VERIFIED, admin_consent: "True" }),
      );
      expect(location(res)).toBe("http://localhost:3000/login?next=/app/connections");
      expect(adminRpc).not.toHaveBeenCalled();
      expect(redeemCode).not.toHaveBeenCalled();
      expect(checkAzureAccess).not.toHaveBeenCalled();
    });

    it(`${name}: a session downgraded to aal1 (token still claims aal2) does no secret-key work`, async () => {
      cookie(name === "signin");
      transaction(phase);
      signedIn.sessionAal = "aal1";
      const res = await route()(
        req(path, { state: STATE, code: "c", tenant: VERIFIED, admin_consent: "True" }),
      );
      expect(location(res)).toContain("/mfa");
      expect(adminRpc).not.toHaveBeenCalled();
    });

    it(`${name}: every secret-key step carries the live session for the database re-check`, async () => {
      cookie(name === "signin");
      transaction(phase);
      await route()(
        req(path, { state: STATE, code: "c", tenant: VERIFIED, admin_consent: "True" }),
      );
      expect(adminRpc.mock.calls.length).toBeGreaterThan(0);
      for (const [name, args] of adminRpc.mock.calls)
        // The list is written after the bound step checked the session; it re-checks the actor.
        expect(args).toMatchObject(
          name === "record_connection_subscriptions"
            ? { p_actor: USER }
            : { p_actor: USER, p_session_id: SESSION },
        );
    });
  }
});

describe("F-155 step 3: /api/azure/consent/callback", () => {
  const cookie = () => (jar.value = JSON.stringify({ state: STATE, userId: USER }));
  const success = { state: STATE, admin_consent: "True", tenant: VERIFIED };

  it("binds the verified tenant, records the check and the list, and reads nothing yet", async () => {
    cookie();
    transaction("consent");
    const capabilities = {
      inventory: {
        status: "available",
        checkedAt: "2026-12-07T12:00:00Z",
        source: "connection_check",
      },
    };
    checkAzureAccess.mockResolvedValue({
      ok: true,
      subscriptions: [
        {
          subscriptionId: "s1",
          displayName: "S1",
          state: "Enabled",
          tenantId: VERIFIED.toUpperCase(),
        },
      ],
      capabilities,
    });
    const res = await callback(req("/api/azure/consent/callback", success));
    // G-02: every capability is checked (read-only) with the verified tenant.
    expect(checkAzureAccess).toHaveBeenCalledWith(expect.objectContaining({ tenantId: VERIFIED }), {
      probe: true,
    });
    expect(called("complete_consent_connection")[0]![1]).toMatchObject({
      p_state_hash: hash(STATE),
      p_actor: USER,
      p_subscription_ids: ["s1"],
    });
    // Recorded for the bound connection, with the actor re-checked by the database.
    expect(called("record_connection_check")[0]![1]).toEqual({
      p_connection_id: CONN,
      p_actor: USER,
      p_capabilities: capabilities,
    });
    expect(called("record_connection_subscriptions")[0]![1]).toEqual({
      p_connection_id: CONN,
      p_actor: USER,
      p_subscriptions: [{ id: "s1", name: "S1", state: "Enabled", tenant: VERIFIED.toLowerCase() }],
    });
    expect(syncRequests()).toEqual([]);
    expect(location(res)).toContain(`/app/connections?connection=${CONN}&connected=1`);
  });

  it("keeps the directory that was to follow, through both steps and after a refusal", async () => {
    jar.value = JSON.stringify({
      state: STATE,
      userId: USER,
      verifier: VERIFIER,
      then: "directory",
    });
    transaction("sign_in");
    await signin(req("/api/azure/consent/signin", { state: STATE, code: "c" }));
    jar.value = jar.set.mock.calls.at(-1)![1] as string;
    const next = JSON.parse(jar.value) as { state: string; then?: string; verifier?: string };
    expect(next.verifier).toBeUndefined();
    expect(next.then).toBe("directory");
    transaction("consent");
    checkAzureAccess.mockResolvedValue({ ok: true, subscriptions: [], capabilities: {} });
    expect(
      location(
        await callback(req("/api/azure/consent/callback", { ...success, state: next.state })),
      ),
    ).toMatch(new RegExp(`/app/connections\\?connection=${CONN}.*&then=${CONN}$`));
    for (const [then, suffix] of [
      ["directory", "&then=directory"],
      ["https://evil.example", ""],
      [undefined, ""],
    ] as const) {
      jar.value = JSON.stringify({ state: STATE, userId: USER, then });
      transaction("consent");
      const refused = location(
        await callback(req("/api/azure/consent/callback", { state: STATE, error: "denied" })),
      );
      expect(refused.endsWith(`/app/connections/new?consent=denied${suffix}`)).toBe(true);
    }
  });

  it("a consent renewed for a connection that is monitored already continues with a sync", async () => {
    cookie();
    transaction("consent");
    monitored = [{ id: "row" }];
    checkAzureAccess.mockResolvedValue({
      ok: true,
      subscriptions: [
        {
          subscriptionId: "s1",
          displayName: "S1",
          state: "Enabled",
          tenantId: VERIFIED.toUpperCase(),
        },
      ],
    });
    await callback(req("/api/azure/consent/callback", success));
    expect(userRpc).toHaveBeenCalledWith("request_sync", { p_connection_id: CONN, p_kind: "full" });
  });

  it("rejects a substituted tenant without checking access, binding or syncing", async () => {
    cookie();
    transaction("consent");
    const res = await callback(req("/api/azure/consent/callback", { ...success, tenant: VICTIM }));
    expect(location(res)).toContain("consent=invalid");
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(called("complete_consent_connection")).toHaveLength(0);
    expect(syncRequests()).toEqual([]);
  });

  it("does not bind a tenant for a session without two-step verification", async () => {
    cookie();
    transaction("consent");
    signedIn.aal = "aal1";
    expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
      "/mfa?next=",
    );
    expect(called("azure_consent_lookup")).toHaveLength(0);
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(called("complete_consent_connection")).toHaveLength(0);
  });

  it("rejects a forged success that skipped the verified sign-in", async () => {
    cookie();
    transaction("sign_in");
    expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
      "consent=invalid",
    );
    jar.value = JSON.stringify({ state: STATE, userId: USER, verifier: VERIFIER });
    transaction("consent");
    expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
      "consent=invalid",
    );
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(called("complete_consent_connection")).toHaveLength(0);
  });

  it("rejects a replay or a different user, and discards on denied consent", async () => {
    cookie();
    transaction(null);
    expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
      "consent=invalid",
    );
    cookie();
    signedIn.id = "00000000-0000-4000-8000-0000000000bb";
    transaction("consent");
    expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
      "/login",
    );
    signedIn.id = USER;
    cookie();
    expect(
      location(
        await callback(
          req("/api/azure/consent/callback", {
            state: STATE,
            error: "access_denied",
            admin_consent: "True",
          }),
        ),
      ),
    ).toContain("consent=denied");
    expect(deleted).toEqual([CONN]);
    expect(checkAzureAccess).not.toHaveBeenCalled();
    expect(syncRequests()).toEqual([]);
  });

  it("does not discard or sync when a concurrent callback already consumed it", async () => {
    cookie();
    transaction("consent");
    const base = adminRpc.getMockImplementation()!;
    adminRpc.mockImplementation((name, args) =>
      name === "complete_consent_connection"
        ? { data: null, error: { code: "22023" } }
        : base(name, args),
    );
    expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
      "consent=invalid",
    );
    expect(deleted).toEqual([]);
    expect(syncRequests()).toEqual([]);
  });

  it("reports a scope mismatch and a revoked permission without syncing", async () => {
    const base = () => transaction("consent");
    for (const [code, shown] of [
      ["CL001", "scope"],
      ["42501", "invalid"],
      ["23505", "duplicate"],
    ] as const) {
      cookie();
      base();
      const fallback = adminRpc.getMockImplementation()!;
      adminRpc.mockImplementation((name, args) =>
        name === "complete_consent_connection"
          ? { data: null, error: { code } }
          : fallback(name, args),
      );
      expect(location(await callback(req("/api/azure/consent/callback", success)))).toContain(
        `consent=${shown}`,
      );
    }
    expect(syncRequests()).toEqual([]);
  });
});
