import { describe, expect, it, vi } from "vitest";
import {
  refusalError,
  resolveWorkerScope,
  runScopedMaintenance,
  WorkerScopeError,
} from "@/lib/sync/scoped-worker";
import { processNextJob, runMaintenance, WorkerDbError } from "@/lib/sync/worker";

/**
 * C1 manual acceptance: the development-only scoped worker works on one connection. Its
 * maintenance runs only the scoped recovery and retry reconciler (no scheduled syncs,
 * retention or profile-picture sweep), its claims go through the scoped queue, and a job of
 * another connection is never run. Normal operation is unchanged.
 */

const SCOPE = "5c09ed00-0000-4000-8000-000000000001";
const OTHER = "07e40000-0000-4000-8000-000000000002";

function rpcDb(answer: (name: string) => { data: unknown; error: unknown }) {
  const calls: [string, unknown][] = [];
  const db = {
    rpc: vi.fn(async (name: string, args: unknown) => {
      calls.push([name, args]);
      return answer(name);
    }),
    storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) },
  };
  return { db: db as never, calls };
}

describe("scoped maintenance", () => {
  it("runs only the scoped recovery and retry reconciler, for the scoped connection", async () => {
    const { db, calls } = rpcDb(() => ({ data: 0, error: null }));
    await runScopedMaintenance(db, SCOPE);
    expect(calls).toEqual([
      ["recover_stale_sync_jobs_scoped", { p_connection_id: SCOPE, p_stale_seconds: 600 }],
      ["schedule_pending_sync_follow_ups_scoped", { p_connection_id: SCOPE, p_limit: 100 }],
    ]);
  });

  it("logs failures by database code only", async () => {
    const log = vi.fn();
    const { db } = rpcDb(() => ({
      data: null,
      error: { code: "P0002", message: "TEST_ONLY_CANARY detail" },
    }));
    await runScopedMaintenance(db, SCOPE, log);
    const text = log.mock.calls.flat().join(" ");
    expect(text).toContain("recover_stale_sync_jobs_scoped failed (P0002)");
    expect(text).toContain("schedule_pending_sync_follow_ups_scoped failed (P0002)");
    expect(text).not.toContain("TEST_ONLY_CANARY");
  });

  it("leaves normal maintenance unchanged", async () => {
    const { db, calls } = rpcDb((name) => ({
      data:
        name === "apply_retention"
          ? { failed_organizations: [] }
          : name === "avatar_orphans"
            ? []
            : 0,
      error: null,
    }));
    await runMaintenance(db);
    expect(calls.map((c) => c[0])).toEqual([
      "recover_stale_sync_jobs",
      "enqueue_scheduled_syncs",
      "schedule_pending_sync_follow_ups",
      "notify_expiring_credentials",
      "apply_retention",
      "avatar_orphans",
    ]);
  });
});

describe("claiming in scoped mode", () => {
  const base = { workerId: "w", leaseClient: vi.fn() };

  it("claims through the scoped queue with the scope", async () => {
    const { db, calls } = rpcDb(() => ({ data: [], error: null }));
    expect(await processNextJob({ ...base, db, scopeConnectionId: SCOPE })).toBeNull();
    expect(calls).toEqual([
      ["claim_sync_job_scoped", { p_worker: "w", p_connection_id: SCOPE, p_contract: 4 }],
    ]);
  });

  it("claims from the whole queue without a scope, as before", async () => {
    const { db, calls } = rpcDb(() => ({ data: [], error: null }));
    expect(await processNextJob({ ...base, db })).toBeNull();
    expect(calls).toEqual([["claim_sync_job", { p_worker: "w", p_contract: 4 }]]);
  });

  it("never runs a job of another connection", async () => {
    const leaseClient = vi.fn();
    const { db } = rpcDb(() => ({
      data: [{ id: "j1", connection_id: OTHER, claim_generation: 1 }],
      error: null,
    }));
    await expect(
      processNextJob({ ...base, leaseClient, db, scopeConnectionId: SCOPE }),
    ).rejects.toThrow(WorkerDbError);
    expect(leaseClient).not.toHaveBeenCalled();
  });
});

describe("resolving the scope", () => {
  /** `check` is the database's answer to `check_worker_scope` (null: the scope is accepted). */
  function tableDb(
    rows: Record<string, unknown>,
    check: { code: string; message: string } | null = null,
  ) {
    const query = (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
      };
      return q;
    };
    return {
      from: vi.fn(query),
      rpc: vi.fn(async () => ({ data: null, error: check })),
    } as never;
  }
  const conn = {
    id: SCOPE,
    display_name: "CloudOps Azure Lab2",
    status: "pending",
    provider: "azure",
    is_synthetic: false,
    auth_method: "service_principal",
    organization_id: OTHER,
  };

  it("describes the scoped connection", async () => {
    const scope = await resolveWorkerScope(
      tableDb({ cloud_connections: conn, organizations: { name: "C1 Acceptance Testing" } }),
      SCOPE,
    );
    expect(scope).toEqual({
      connectionId: SCOPE,
      connectionName: "CloudOps Azure Lab2",
      connectionStatus: "pending",
      organizationId: OTHER,
      organizationName: "C1 Acceptance Testing",
      provider: "azure",
    });
  });

  it("refuses a missing, synthetic or non-Azure connection", async () => {
    const org = { organizations: { name: "Org" } };
    await expect(resolveWorkerScope(tableDb(org), SCOPE)).rejects.toThrow(/does not exist/);
    for (const bad of [{ is_synthetic: true }, { auth_method: "synthetic" }])
      await expect(
        resolveWorkerScope(tableDb({ ...org, cloud_connections: { ...conn, ...bad } }), SCOPE),
      ).rejects.toThrow(/synthetic/);
    await expect(
      resolveWorkerScope(
        tableDb({ ...org, cloud_connections: { ...conn, provider: "aws" } }),
        SCOPE,
      ),
    ).rejects.toThrow(/neither an Azure nor a Microsoft Graph connection/);
    await expect(resolveWorkerScope(tableDb({ cloud_connections: conn }), SCOPE)).rejects.toThrow(
      /organization could not be read/,
    );
  });

  it("asks the database for the remaining rules and refuses with its reason (SW-01, R1-02)", async () => {
    const rows = { cloud_connections: conn, organizations: { name: "Org" } };
    const ok = tableDb(rows);
    await resolveWorkerScope(ok, SCOPE);
    expect((ok as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith(
      "check_worker_scope",
      { p_connection_id: SCOPE },
    );
    for (const reason of [
      "the scoped connection must be the only connection of its provider in its client and organization",
      "the organization's data cannot be attributed to the scoped connection alone",
    ])
      await expect(
        resolveWorkerScope(
          tableDb(rows, { code: "55000", message: `scoped worker: ${reason}` }),
          SCOPE,
        ),
      ).rejects.toThrow(reason);
    // Any other database error refuses with its code only.
    await expect(
      resolveWorkerScope(tableDb(rows, { code: "57014", message: "secret detail" }), SCOPE),
    ).rejects.toThrow(/^The scope could not be checked \(database error 57014\)$/);
  });
});

describe("refusalError (F-240, CX-VREM-F-04)", () => {
  it("keeps an operator message from WorkerScopeError", () => {
    const e = new WorkerScopeError("The scoped connection does not exist");
    expect(refusalError(e)).toBe(e);
  });
  it("reduces any other error, such as an unexpected preflight failure, to its type", () => {
    const canary = "TEST_ONLY_CANARY sb_secret_abc https://user:pw@db.example.invalid";
    const out = refusalError(new TypeError(canary));
    expect(out.message).toBe("TypeError");
    expect(out.message).not.toContain("TEST_ONLY_CANARY");
    expect(refusalError(canary).message).not.toContain("TEST_ONLY_CANARY");
  });
});
