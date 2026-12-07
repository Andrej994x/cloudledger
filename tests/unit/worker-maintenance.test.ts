import { describe, expect, it, vi } from "vitest";
import { runMaintenance } from "@/lib/sync/worker";

/**
 * F-22: maintenance steps are independent, and organizations that apply_retention could not
 * process are reported instead of silently ignored.
 */

type Rpc = (name: string) => Promise<{ data: unknown; error: { message: string } | null }>;
const fakeDb = (rpc: Rpc) =>
  ({ rpc: vi.fn(rpc) }) as unknown as Parameters<typeof runMaintenance>[0];

describe("runMaintenance", () => {
  it("reports organizations skipped by retention", async () => {
    const log = vi.fn();
    await runMaintenance(
      fakeDb(async (name) =>
        name === "apply_retention"
          ? { data: { metrics: 0, failed_organizations: ["org-1", "org-2"] }, error: null }
          : { data: 0, error: null },
      ),
      log,
    );
    expect(log).toHaveBeenCalledWith("apply_retention skipped 2 organization(s): org-1, org-2");
  });

  it("a failing step does not stop the following steps", async () => {
    const log = vi.fn();
    const db = fakeDb(async (name) =>
      name === "enqueue_scheduled_syncs"
        ? { data: null, error: { message: "boom" } }
        : { data: name === "apply_retention" ? { failed_organizations: [] } : 0, error: null },
    );
    await runMaintenance(db, log);
    expect(
      (db as unknown as { rpc: { mock: { calls: string[][] } } }).rpc.mock.calls.map((c) => c[0]),
    ).toEqual(["recover_stale_sync_jobs", "enqueue_scheduled_syncs", "apply_retention"]);
    expect(log).toHaveBeenCalledWith("enqueue_scheduled_syncs failed: boom");
    expect(log).toHaveBeenCalledTimes(1);
  });
});
