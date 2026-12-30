import { describe, expect, it, vi } from "vitest";
import { runMaintenance } from "@/lib/sync/worker";

/**
 * F-22: maintenance steps are independent, and organizations that apply_retention could not
 * process are reported instead of silently ignored. R4 (OD-10): orphaned profile pictures are
 * removed on every run.
 */

type Rpc = (name: string) => Promise<{ data: unknown; error: { message: string } | null }>;
const storageRemove = vi.fn(async (_paths: string[]) => ({ data: [], error: null }));
const fakeDb = (rpc: Rpc) =>
  ({
    rpc: vi.fn(async (name: string) =>
      name === "avatar_orphans" ? { data: [], error: null } : rpc(name),
    ),
    storage: { from: () => ({ remove: storageRemove }) },
  }) as unknown as Parameters<typeof runMaintenance>[0];

describe("runMaintenance", () => {
  /** A database from before 20261230000200 does not know the newer functions. */
  const olderDb = (rpc: Rpc) =>
    fakeDb(async (name) =>
      /^(claim_retention|apply_organization|apply_account|announce_)/.test(name)
        ? {
            data: null,
            error: { message: "Could not find the function", code: "PGRST202" } as never,
          }
        : rpc(name),
    );
  const names = (db: unknown) =>
    (db as { rpc: { mock: { calls: string[][] } } }).rpc.mock.calls.map((c) => c[0]);

  it("reports organizations skipped by retention on an older database", async () => {
    const log = vi.fn();
    const db = olderDb(async (name) =>
      name === "apply_retention"
        ? { data: { metrics: 0, failed_organizations: ["org-1", "org-2"] }, error: null }
        : { data: name === "notify_expiring_credentials" ? 3 : 0, error: null },
    );
    await runMaintenance(db, log);
    expect(log.mock.calls.flat()).toEqual([
      "created 3 credential notice(s)",
      "apply_retention skipped 2 organization(s): org-1, org-2",
    ]);
    expect(names(db)).toEqual([
      "recover_stale_sync_jobs",
      "enqueue_scheduled_syncs",
      "schedule_pending_sync_follow_ups",
      "announce_expiring_credentials",
      "notify_expiring_credentials",
      "claim_retention_organization",
      "apply_retention",
      "avatar_orphans",
    ]);
  });

  it("a failure on an older database is logged by code only", async () => {
    const log = vi.fn();
    await runMaintenance(
      olderDb(async () => ({
        data: null,
        error: { message: "TEST_ONLY_CANARY detail", code: "XX000" } as never,
      })),
      log,
    );
    const text = log.mock.calls.flat().join(" ");
    expect(text).not.toContain("TEST_ONLY_CANARY");
    expect(text).toContain("apply_retention failed (XX000)");
    expect(text).toContain("notify_expiring_credentials failed (XX000)");
  });

  it("a failing step does not stop the following steps", async () => {
    const log = vi.fn();
    const db = fakeDb(async (name) =>
      name === "enqueue_scheduled_syncs"
        ? { data: null, error: { message: "boom" } }
        : { data: name === "claim_retention_organization" ? null : 0, error: null },
    );
    await runMaintenance(db, log);
    expect(names(db)).toEqual([
      "recover_stale_sync_jobs",
      "enqueue_scheduled_syncs",
      "schedule_pending_sync_follow_ups",
      "announce_expiring_credentials",
      "claim_retention_organization",
      "apply_account_retention",
      "avatar_orphans",
    ]);
    expect(log).toHaveBeenCalledWith("enqueue_scheduled_syncs failed (unknown)");
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("logs database failures by code only (F-240)", async () => {
    const log = vi.fn();
    await runMaintenance(
      fakeDb(async () => ({
        data: null,
        error: { message: "TEST_ONLY_CANARY detail", code: "XX000" } as never,
      })),
      log,
    );
    const text = log.mock.calls.flat().join(" ");
    expect(text).not.toContain("TEST_ONLY_CANARY");
    for (const name of [
      "announce_expiring_credentials",
      "claim_retention_organization",
      "apply_account_retention",
    ])
      expect(text).toContain(`${name} failed (XX000)`);
  });

  it("removes orphaned profile pictures past the upload grace period (OD-10)", async () => {
    const log = vi.fn();
    let orphans = ["u/avatar-a.webp", "u/avatar-b.webp"];
    storageRemove.mockImplementation(async (paths: string[]) => {
      orphans = orphans.filter((p) => !paths.includes(p));
      return { data: [], error: null };
    });
    const rpc = vi.fn(async (name: string, args?: unknown) =>
      name === "avatar_orphans"
        ? { data: orphans.map((n) => ({ name: n })), error: null }
        : {
            data: name === "apply_retention" ? { failed_organizations: [] } : 0,
            error: null,
            args,
          },
    );
    await runMaintenance(
      {
        rpc,
        storage: { from: () => ({ remove: storageRemove }) },
      } as unknown as Parameters<typeof runMaintenance>[0],
      log,
    );
    expect(rpc).toHaveBeenCalledWith("avatar_orphans", { p_grace_seconds: 900 });
    expect(storageRemove).toHaveBeenCalledWith(["u/avatar-a.webp", "u/avatar-b.webp"]);
    expect(log).toHaveBeenCalledWith("removed 2 orphaned profile picture(s)");
  });
});
