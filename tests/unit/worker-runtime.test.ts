import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseWorkerArgs,
  runWorkerLoop,
  scopedWorkerEnvironment,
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
  // Normal operation: no scope, exactly as before the scoped mode existed.
  const unscoped = { scopeConnectionId: null, preflight: false };

  it("parses --once and both forms of --max-seconds", () => {
    expect(parseWorkerArgs([])).toEqual({ once: false, maxSeconds: null, ...unscoped });
    expect(parseWorkerArgs(["--once", "--max-seconds", "840"])).toEqual({
      once: true,
      maxSeconds: 840,
      ...unscoped,
    });
    expect(parseWorkerArgs(["--max-seconds=60"])).toEqual({
      once: false,
      maxSeconds: 60,
      ...unscoped,
    });
    expect(parseWorkerArgs(["--", "--once"])).toEqual({
      once: true,
      maxSeconds: null,
      ...unscoped,
    });
    for (const bad of [["--max-seconds"], ["--max-seconds=0"], ["--max-seconds", "1.5"]])
      expect(() => parseWorkerArgs(bad)).toThrow(/positive integer/);
  });

  it("parses the development-only connection scope and preflight", () => {
    const id = "0B7F3C1E-2A4D-4E5F-8A9B-0C1D2E3F4A5B";
    expect(parseWorkerArgs(["--scope-connection", id])).toEqual({
      once: false,
      maxSeconds: null,
      scopeConnectionId: id.toLowerCase(),
      preflight: false,
    });
    expect(
      parseWorkerArgs([`--scope-connection=${id}`, "--preflight", "--once", "--max-seconds=60"]),
    ).toEqual({ once: true, maxSeconds: 60, scopeConnectionId: id.toLowerCase(), preflight: true });
  });

  it("fails closed on a missing, invalid or repeated scope and on unknown arguments (C1)", () => {
    const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
    const cases: [string[], RegExp][] = [
      [["--scope-connection"], /must be the connection's id/],
      [["--scope-connection="], /must be the connection's id/],
      [["--scope-connection", "--once"], /must be the connection's id/],
      [["--scope-connection", "CloudOps Azure Lab2"], /must be the connection's id/],
      [["--scope-connection", `${id}x`], /must be the connection's id/],
      [["--scope-connection", id, "--scope-connection", id], /only once/],
      [["--preflight"], /only available with --scope-connection/],
      // A mistyped scope flag must never start an unscoped worker.
      [["--scope-conection", id], /Unknown worker argument/],
      [["--scope", id], /Unknown worker argument/],
      [["--connection", id], /Unknown worker argument/],
      [[id], /Unknown worker argument/],
    ];
    for (const [argv, message] of cases) expect(() => parseWorkerArgs(argv)).toThrow(message);
  });

  describe("scoped mode environment (development only)", () => {
    const local = {
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      EMAIL_TRANSPORT: "mailpit",
      MAILPIT_URL: "http://127.0.0.1:54324",
    };

    it("accepts a developer machine and reports where it points", () => {
      expect(scopedWorkerEnvironment(local)).toEqual({
        supabase: "127.0.0.1:54321",
        email: { transport: "mailpit", mailpit: "127.0.0.1:54324" },
      });
      expect(
        scopedWorkerEnvironment({
          NEXT_PUBLIC_SUPABASE_URL: "http://[::1]:54321",
          NODE_ENV: "development",
        }),
      ).toEqual({ supabase: "[::1]:54321", email: { transport: "console", mailpit: null } });
      for (const transport of ["file", "console", "none"])
        expect(scopedWorkerEnvironment({ ...local, EMAIL_TRANSPORT: transport }).email).toEqual({
          transport,
          mailpit: null,
        });
    });

    it("refuses production, remote services and unknown email transports", () => {
      const cases: [Record<string, string | undefined>, RegExp][] = [
        [{ ...local, NODE_ENV: "production" }, /NODE_ENV=production/],
        [{ ...local, NEXT_PUBLIC_SUPABASE_URL: undefined }, /NEXT_PUBLIC_SUPABASE_URL must be set/],
        [
          { ...local, NEXT_PUBLIC_SUPABASE_URL: "https://abcd.supabase.co" },
          /NEXT_PUBLIC_SUPABASE_URL must point at this machine/,
        ],
        [
          { ...local, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1.example.com:54321" },
          /NEXT_PUBLIC_SUPABASE_URL must point at this machine/,
        ],
        [
          { ...local, NEXT_PUBLIC_SUPABASE_URL: "postgres://127.0.0.1:54322" },
          /NEXT_PUBLIC_SUPABASE_URL must point at this machine/,
        ],
        [
          { ...local, NEXT_PUBLIC_APP_URL: "https://app.cloudledger.example" },
          /NEXT_PUBLIC_APP_URL must point at this machine/,
        ],
        [{ ...local, EMAIL_TRANSPORT: "smtp" }, /only the local email transports/],
        [{ ...local, MAILPIT_URL: "http://mail.example.com:8025" }, /MAILPIT_URL must point/],
      ];
      for (const [env, message] of cases)
        expect(() => scopedWorkerEnvironment(env)).toThrow(message);
    });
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
