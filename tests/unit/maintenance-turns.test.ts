import { describe, expect, it, vi } from "vitest";
import { RETENTION_KINDS, runRetention } from "@/lib/sync/retention";

/** C-06: how the worker goes through the organizations; the deletion itself is tested in SQL. */
type Answer = { data: unknown; error: { code: string; message: string } | null };
const ok = (data: unknown): Answer => ({ data, error: null });
const refused = (code: string): Answer => ({
  data: null,
  error: { code, message: "TEST_ONLY_CANARY detail" },
});

function fake(queue: string[], step: (org: string, kinds?: string[]) => Answer | Promise<Answer>) {
  const steps: { org: string; kinds?: string[] }[] = [];
  const rpc = vi.fn(async (name: string, args?: { p_org: string; p_kinds?: string[] }) => {
    if (name === "claim_retention_organization") return ok(queue.shift() ?? null);
    if (name === "apply_organization_retention") {
      steps.push({ org: args!.p_org, kinds: args!.p_kinds });
      return step(args!.p_org, args!.p_kinds);
    }
    return ok({ deleted: 0, more: false });
  });
  return { db: { rpc } as unknown as Parameters<typeof runRetention>[0], rpc, steps };
}
const done = ok({ deleted: {}, failed: {}, unreadable_settings: [], more: false });

describe("runRetention", () => {
  it("goes through every organization that is due, then the accounts", async () => {
    const { db, rpc, steps } = fake(["a", "b", "c"], () => done);
    const log = vi.fn();
    await runRetention(db, log);
    expect(steps).toEqual(["a", "b", "c"].map((org) => ({ org, kinds: undefined })));
    expect(rpc.mock.calls.at(-1)![0]).toBe("apply_account_retention");
    expect(log).not.toHaveBeenCalled();
  });

  it("an organization that runs into the time limit is tried kind by kind; others go on", async () => {
    const { db, steps } = fake(["slow-1", "fine"], (org, kinds) =>
      org === "slow-1" && (!kinds || kinds.includes("metrics")) ? refused("57014") : done,
    );
    const log = vi.fn();
    await runRetention(db, log);
    expect(steps.filter((s) => s.org === "slow-1").map((s) => s.kinds?.join() ?? "all")).toEqual([
      "all",
      ...RETENTION_KINDS,
    ]);
    expect(steps.at(-1)).toEqual({ org: "fine", kinds: undefined });
    expect(log.mock.calls.flat()).toEqual([
      "retention: organization slow-1 failed (57014); trying each kind alone",
      "retention: metrics of organization slow-1 failed (57014)",
    ]);
  });

  it("the kind that failed comes last the next time, until it works again", async () => {
    let broken = true;
    const answer = (org: string, kinds?: string[]) =>
      broken && org === "slow-2" && (!kinds || kinds.includes("directory"))
        ? refused("57014")
        : done;
    await runRetention(fake(["slow-2"], answer).db, vi.fn());
    const again = fake(["slow-2"], answer);
    await runRetention(again.db, vi.fn());
    expect(again.steps[0]!.kinds).toEqual(["staged"]);
    expect(again.steps.at(-1)!.kinds).toEqual(["directory"]);
    broken = false;
    await runRetention(fake(["slow-2"], answer).db, vi.fn());
    const after = fake(["slow-2"], answer);
    await runRetention(after.db, vi.fn());
    expect(after.steps).toEqual([{ org: "slow-2", kinds: undefined }]);
  });

  it("says each problem once, by code, and names settings it cannot read", async () => {
    const { db } = fake(["x", "x", "x"], () =>
      ok({ failed: { changes: "XX000" }, unreadable_settings: ["metrics"], more: true }),
    );
    const log = vi.fn();
    await runRetention(db, log);
    expect(log.mock.calls.flat()).toEqual([
      "retention: changes of organization x failed (XX000)",
      "retention: organization x has unreadable settings; not deleted: metrics",
    ]);
    expect(log.mock.calls.flat().join()).not.toContain("TEST_ONLY_CANARY");
  });

  it("stops at its time budget, between organizations and between kinds", async () => {
    let now = 0;
    const { db, steps } = fake(["y", "z"], (_org, kinds) => {
      now += 20;
      return kinds ? done : refused("57014");
    });
    const log = vi.fn();
    await runRetention(db, log, { budgetMs: 50, clock: () => now });
    expect(steps.map((s) => s.org)).toEqual(["y", "y", "y"]);
    expect(log).toHaveBeenCalledWith("retention: not finished in this run; the next one continues");
  });
});
