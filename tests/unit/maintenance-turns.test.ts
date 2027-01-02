import { describe, expect, it, vi } from "vitest";
import { runMaintenanceTurns } from "@/lib/sync/maintenance-turns";

/** C-06: how the worker goes through the turns; the deletion itself is tested in the database. */
type Answer = { data: unknown; error: { code: string; message: string } | null };
const ok = (data: unknown): Answer => ({ data, error: null });
const refused = (code: string): Answer => ({
  data: null,
  error: { code, message: "TEST_ONLY_CANARY detail" },
});
type Turn = [task: string, subject: string];

function fake(queue: Turn[], run: (...turn: Turn) => Answer) {
  const done: Turn[] = [];
  const rpc = vi.fn(async (name: string, args?: { p_task: string; p_subject: string }) => {
    if (name === "refresh_maintenance_turns") return ok(null);
    if (name === "claim_maintenance_turn") {
      const [task, subject_id] = queue.shift() ?? [null, null];
      return ok({ task, subject_id });
    }
    done.push([args!.p_task, args!.p_subject]);
    return run(args!.p_task, args!.p_subject);
  });
  return { db: { rpc } as unknown as Parameters<typeof runMaintenanceTurns>[0], rpc, done };
}

describe("runMaintenanceTurns", () => {
  it("does every turn that is due, in the order of the database", async () => {
    const turns: Turn[] = [
      ["directory", "a"],
      ["metrics", "b"],
      ["security_events", "0"],
    ];
    const { db, done } = fake([...turns], () => ok({ deleted: 3, more: false }));
    const log = vi.fn();
    await runMaintenanceTurns(db, log);
    expect(done).toEqual(turns);
    expect(log).not.toHaveBeenCalled();
  });

  it("a turn that fails is named by code and the others go on", async () => {
    const turns: Turn[] = [
      ["metrics", "slow"],
      ["notices", "connection-1"],
      ["security_events", "0"],
      ["metrics", "fine"],
      ["notices", "connection-2"],
    ];
    const { db, done } = fake([...turns], (task, subject) =>
      subject === "fine"
        ? ok({ deleted: 1 })
        : subject === "connection-2"
          ? ok({ sent: 2 })
          : refused("57014"),
    );
    const log = vi.fn();
    await runMaintenanceTurns(db, log);
    expect(done).toEqual(turns);
    expect(log.mock.calls.flat()).toEqual([
      "maintenance: metrics of organization slow failed (57014)",
      "maintenance: notices of connection connection-1 failed (57014)",
      "maintenance: security_events failed (57014)",
      "created 2 credential notice(s)",
    ]);
  });

  it("settings that cannot be read are reported once for an organization", async () => {
    const { db } = fake(
      [
        ["metrics", "x"],
        ["changes", "x"],
        ["metrics", "y"],
      ],
      (_task, subject) => ok({ deleted: 0, unreadable_settings: subject === "x" }),
    );
    const log = vi.fn();
    await runMaintenanceTurns(db, log);
    expect(log.mock.calls.flat()).toEqual([
      "maintenance: organization x has unreadable settings; not deleted: metrics, changes",
    ]);
  });

  it("stops at its time budget and says that more is waiting", async () => {
    let now = 0;
    const queue: Turn[] = Array.from({ length: 5 }, (_, i) => ["metrics", `o${i}`]);
    const { db, done } = fake(queue, () => {
      now += 20;
      return ok({ deleted: 0 });
    });
    const log = vi.fn();
    await runMaintenanceTurns(db, log, { budgetMs: 50, clock: () => now });
    expect(done).toHaveLength(3);
    expect(queue).toHaveLength(2);
    expect(log.mock.calls.flat()).toEqual([
      "maintenance: not finished in this run; the next one continues",
    ]);
  });

  it("a turn without any answer is given up, and the next run continues", async () => {
    vi.useFakeTimers();
    try {
      const queue: Turn[] = [
        ["metrics", "silent"],
        ["metrics", "next"],
      ];
      const { db } = fake(queue, () => new Promise<never>(() => {}) as never);
      const log = vi.fn();
      const run = runMaintenanceTurns(db, log);
      await vi.advanceTimersByTimeAsync(39_000);
      expect(log).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      await run;
      expect(log.mock.calls.flat()).toEqual([
        "maintenance: metrics of organization silent failed (no answer)",
        "maintenance: not finished in this run; the next one continues",
      ]);
      expect(queue).toEqual([["metrics", "next"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an older database without any answer does not hold the worker either", async () => {
    vi.useFakeTimers();
    try {
      const rpc = vi.fn((name: string) =>
        name === "refresh_maintenance_turns"
          ? Promise.resolve(refused("PGRST202"))
          : new Promise<never>(() => {}),
      );
      const log = vi.fn();
      const run = runMaintenanceTurns({ rpc } as never, log);
      await vi.advanceTimersByTimeAsync(81_000);
      await run;
      expect(log.mock.calls.flat()).toEqual([
        "notify_expiring_credentials gave no answer",
        "apply_retention gave no answer",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a queue that cannot be read ends the run", async () => {
    const rpc = vi.fn(async () => refused("08006"));
    const log = vi.fn();
    await runMaintenanceTurns({ rpc } as never, log);
    expect(log.mock.calls.flat()).toEqual([
      "refresh_maintenance_turns failed (08006)",
      "claim_maintenance_turn failed (08006)",
    ]);
  });
});
