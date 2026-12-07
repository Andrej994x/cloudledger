import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseWorkerArgs,
  runWorkerLoop,
  startHealthServer,
  WorkerHealth,
  workerRuntimeConfig,
  type WorkerLoopDeps,
} from "@/lib/sync/worker-runtime";

/**
 * G-05 (R37): the worker can be hosted as an always-on process with a health check, or run by
 * a scheduler as a bounded job. A job is never interrupted; a stop signal or the end of the
 * time budget only stops new claims.
 */

const CFG = { pollStaleMs: 120_000, maxJobMs: 60 * 60_000, maxPollFailures: 3 };

describe("worker arguments and configuration", () => {
  it("parses --once and both forms of --max-seconds", () => {
    expect(parseWorkerArgs([])).toEqual({ once: false, maxSeconds: null });
    expect(parseWorkerArgs(["--once", "--max-seconds", "840"])).toEqual({
      once: true,
      maxSeconds: 840,
    });
    expect(parseWorkerArgs(["--max-seconds=60"])).toEqual({ once: false, maxSeconds: 60 });
    for (const bad of [["--max-seconds"], ["--max-seconds=0"], ["--max-seconds", "1.5"]])
      expect(() => parseWorkerArgs(bad)).toThrow(/positive integer/);
  });

  it("keeps the health endpoint off and on a private interface by default", () => {
    expect(workerRuntimeConfig({})).toMatchObject({
      healthPort: null,
      healthHost: "127.0.0.1",
      maxJobMs: 120 * 60_000,
    });
    expect(
      workerRuntimeConfig({
        WORKER_HEALTH_PORT: "8081",
        WORKER_HEALTH_HOST: "0.0.0.0",
        WORKER_MAX_JOB_MINUTES: "30",
      }),
    ).toMatchObject({ healthPort: 8081, healthHost: "0.0.0.0", maxJobMs: 30 * 60_000 });
    expect(() => workerRuntimeConfig({ WORKER_HEALTH_PORT: "70000" })).toThrow();
  });
});

describe("worker health", () => {
  it("is healthy while polling and while a job runs within the limit", () => {
    const h = new WorkerHealth(CFG, 0);
    expect(h.report(1_000)).toMatchObject({ status: "ok", jobRunning: false });
    h.cycleStarted(1_000);
    expect(h.report(30 * 60_000)).toMatchObject({ status: "ok", jobRunning: true });
    h.cycleFinished(true, 30 * 60_000);
    expect(h.report(30 * 60_000 + 5_000)).toMatchObject({
      status: "ok",
      jobRunning: false,
      lastPollSecondsAgo: 5,
    });
  });

  it("reports a job that runs past the limit", () => {
    const h = new WorkerHealth(CFG, 0);
    h.cycleStarted(0);
    expect(h.report(CFG.maxJobMs + 1)).toMatchObject({
      status: "unhealthy",
      reason: "job_overrun",
    });
  });

  it("reports a loop that stopped polling and a worker that never polled", () => {
    const h = new WorkerHealth(CFG, 0);
    expect(h.report(CFG.pollStaleMs + 1)).toMatchObject({ reason: "starting" });
    h.cycleStarted(0);
    h.cycleFinished(true, 10);
    expect(h.report(10 + CFG.pollStaleMs + 1)).toMatchObject({ reason: "poll_stale" });
  });

  it("reports repeated queue failures and recovers after a successful poll", () => {
    const h = new WorkerHealth(CFG, 0);
    for (let i = 1; i <= 3; i++) {
      h.cycleStarted(i);
      h.cycleFinished(false, i);
    }
    expect(h.report(5)).toMatchObject({ status: "unhealthy", reason: "queue_unreachable" });
    h.cycleStarted(6);
    h.cycleFinished(true, 6);
    expect(h.report(7).status).toBe("ok");
  });

  it("reports stopping after a stop signal", () => {
    const h = new WorkerHealth(CFG, 0);
    h.markStopping();
    expect(h.report(1)).toMatchObject({ status: "unhealthy", reason: "stopping" });
  });
});

describe("health endpoint", () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  });

  async function serve(h: WorkerHealth) {
    const server = await startHealthServer(h, { port: 0, host: "127.0.0.1" });
    close = () => new Promise((r) => server.close(() => r()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("answers 200 when healthy and 503 when not, without tenant data", async () => {
    const h = new WorkerHealth(CFG);
    const base = await serve(h);
    const ok = await fetch(`${base}/health`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const body = await ok.json();
    expect(Object.keys(body).sort()).toEqual([
      "jobRunning",
      "lastPollSecondsAgo",
      "status",
      "uptimeSeconds",
    ]);
    h.markStopping();
    const down = await fetch(`${base}/health`);
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ status: "unhealthy", reason: "stopping" });
  });

  it("serves only GET /health", async () => {
    const base = await serve(new WorkerHealth(CFG));
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/health`, { method: "POST" })).status).toBe(405);
  });
});

describe("worker loop", () => {
  function harness(results: { ran: boolean; ok: boolean }[], opts: { stopAfter?: number } = {}) {
    let t = 0;
    const calls: string[] = [];
    let stopping = false;
    const health = new WorkerHealth(CFG, 0);
    const deps: WorkerLoopDeps = {
      health,
      now: () => t,
      log: (m) => calls.push(`log:${m}`),
      isStopping: () => stopping,
      sleep: async (ms) => {
        calls.push("sleep");
        t += ms;
      },
      deliverEmails: async () => {
        calls.push("emails");
      },
      maintenance: async () => {
        calls.push("maintenance");
      },
      processNext: async () => {
        calls.push("claim");
        t += 60_000; // every claim (and job) takes a minute
        const r = results.shift() ?? { ran: false, ok: true };
        if (
          opts.stopAfter !== undefined &&
          calls.filter((c) => c === "claim").length >= opts.stopAfter
        )
          stopping = true;
        return r;
      },
    };
    return { deps, calls, health };
  }
  const OPTS = {
    once: false,
    maxSeconds: null,
    pollMs: 5_000,
    maintenanceMs: 300_000,
    emailMs: 30_000,
  };

  it("drains the queue once, then delivers emails and exits", async () => {
    const { deps, calls } = harness([
      { ran: true, ok: true },
      { ran: true, ok: true },
    ]);
    expect(await runWorkerLoop(deps, { ...OPTS, once: true })).toEqual({ jobs: 2 });
    expect(calls.filter((c) => c === "claim")).toHaveLength(3);
    expect(calls[0]).toBe("emails");
    expect(calls[1]).toBe("maintenance");
    expect(calls.at(-1)).toBe("emails");
    expect(calls).not.toContain("sleep");
  });

  it("stops claiming when the time budget runs out but finishes the current job", async () => {
    const { deps, calls } = harness(Array.from({ length: 10 }, () => ({ ran: true, ok: true })));
    const out = await runWorkerLoop(deps, { ...OPTS, maxSeconds: 150 });
    // Claims at t=0, 60 and 120 s; the third job ends at 180 s, after the 150 s budget.
    expect(out).toEqual({ jobs: 3 });
    expect(calls).toContain("log:time budget reached; not claiming new jobs");
    expect(calls.at(-1)).toBe("emails");
  });

  it("finishes the current job on a stop signal and claims nothing more", async () => {
    const { deps, calls, health } = harness(
      Array.from({ length: 5 }, () => ({ ran: true, ok: true })),
      { stopAfter: 2 },
    );
    expect(await runWorkerLoop(deps, OPTS)).toEqual({ jobs: 2 });
    expect(calls.filter((c) => c === "claim")).toHaveLength(2);
    expect(health.report(0).jobRunning).toBe(false);
  });

  it("polls an empty queue with a pause and records queue failures in the health report", async () => {
    const { deps, calls, health } = harness(
      [
        { ran: false, ok: false },
        { ran: false, ok: false },
        { ran: false, ok: false },
      ],
      { stopAfter: 3 },
    );
    await runWorkerLoop(deps, OPTS);
    expect(calls.filter((c) => c === "sleep")).toHaveLength(2);
    expect(health.report(180_000 + 10_000)).toMatchObject({ reason: "queue_unreachable" });
  });
});
