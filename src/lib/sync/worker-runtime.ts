import { createServer, type Server } from "node:http";
import { z } from "zod";

/**
 * Process runtime of the synchronization worker (G-05): the polling loop, a time budget for
 * scheduled (bounded) runs and a liveness report for the host's health check. Kept apart from
 * `scripts/worker.ts` so the behaviour is unit-tested; the queue, leases and maintenance live
 * in `./worker`.
 */

export interface WorkerRuntimeConfig {
  /** Port of the health endpoint; `null` turns it off (the default). */
  healthPort: number | null;
  /** Interface the health endpoint binds to. */
  healthHost: string;
  /** A poll older than this (with no job running) makes the worker unhealthy. */
  pollStaleMs: number;
  /** A single job running longer than this makes the worker unhealthy. */
  maxJobMs: number;
  /** Consecutive failed queue polls that make the worker unhealthy. */
  maxPollFailures: number;
}

const runtimeEnv = z.object({
  WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  WORKER_HEALTH_HOST: z.string().min(1).default("127.0.0.1"),
  WORKER_MAX_JOB_MINUTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .default(120),
});

export function workerRuntimeConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerRuntimeConfig {
  const e = runtimeEnv.parse({
    WORKER_HEALTH_PORT: env.WORKER_HEALTH_PORT || undefined,
    WORKER_HEALTH_HOST: env.WORKER_HEALTH_HOST || undefined,
    WORKER_MAX_JOB_MINUTES: env.WORKER_MAX_JOB_MINUTES || undefined,
  });
  return {
    healthPort: e.WORKER_HEALTH_PORT ?? null,
    healthHost: e.WORKER_HEALTH_HOST,
    pollStaleMs: 2 * 60_000,
    maxJobMs: e.WORKER_MAX_JOB_MINUTES * 60_000,
    maxPollFailures: 3,
  };
}

/** Parses `--once` and `--max-seconds N` (or `--max-seconds=N`). */
export function parseWorkerArgs(argv: readonly string[]): {
  once: boolean;
  maxSeconds: number | null;
} {
  let maxSeconds: number | null = null;
  argv.forEach((arg, i) => {
    let value: string | undefined;
    if (arg.startsWith("--max-seconds=")) value = arg.slice("--max-seconds=".length);
    else if (arg === "--max-seconds") value = argv[i + 1] ?? "";
    else return;
    const n = value.trim() === "" ? NaN : Number(value);
    if (!Number.isInteger(n) || n < 1) throw new Error("--max-seconds must be a positive integer");
    maxSeconds = n;
  });
  return { once: argv.includes("--once"), maxSeconds };
}

export type HealthReason =
  "stopping" | "starting" | "job_overrun" | "poll_stale" | "queue_unreachable";

export interface HealthReport {
  status: "ok" | "unhealthy";
  reason?: HealthReason;
  uptimeSeconds: number;
  jobRunning: boolean;
  lastPollSecondsAgo: number | null;
}

/**
 * Liveness of the worker loop. It records when a poll cycle (claim and, if a job was claimed,
 * run) starts and ends, and reports unhealthy when the loop stopped polling, one job runs past
 * the limit, or the queue could not be read several times in a row. The report carries no
 * organization, job or connection data.
 */
export class WorkerHealth {
  private readonly startedAt: number;
  private lastPollAt: number | null = null;
  private cycleStartedAt: number | null = null;
  private pollFailures = 0;
  private stopping = false;

  constructor(
    private readonly cfg: Pick<WorkerRuntimeConfig, "pollStaleMs" | "maxJobMs" | "maxPollFailures">,
    now = Date.now(),
  ) {
    this.startedAt = now;
  }

  cycleStarted(now = Date.now()) {
    this.cycleStartedAt = now;
  }

  cycleFinished(ok: boolean, now = Date.now()) {
    this.cycleStartedAt = null;
    this.lastPollAt = now;
    this.pollFailures = ok ? 0 : this.pollFailures + 1;
  }

  markStopping() {
    this.stopping = true;
  }

  report(now = Date.now()): HealthReport {
    const base = {
      uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
      jobRunning: this.cycleStartedAt !== null,
      lastPollSecondsAgo:
        this.lastPollAt === null ? null : Math.floor((now - this.lastPollAt) / 1000),
    };
    const reason = this.reason(now);
    return reason ? { status: "unhealthy", reason, ...base } : { status: "ok", ...base };
  }

  private reason(now: number): HealthReason | undefined {
    if (this.stopping) return "stopping";
    if (this.cycleStartedAt !== null)
      return now - this.cycleStartedAt > this.cfg.maxJobMs ? "job_overrun" : undefined;
    if (this.pollFailures >= this.cfg.maxPollFailures) return "queue_unreachable";
    const since = this.lastPollAt ?? this.startedAt;
    if (now - since > this.cfg.pollStaleMs)
      return this.lastPollAt === null ? "starting" : "poll_stale";
    return undefined;
  }
}

/**
 * Serves `GET /health` (200 when healthy, 503 otherwise) for container and orchestrator
 * health checks. Read-only, unauthenticated and without tenant data; bind it to a private
 * interface.
 */
export function startHealthServer(
  health: WorkerHealth,
  opts: { port: number; host: string },
): Promise<Server> {
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/health") {
      res.writeHead(404, { "content-type": "application/json" }).end('{"status":"not_found"}');
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" }).end();
      return;
    }
    const report = health.report();
    res
      .writeHead(report.status === "ok" ? 200 : 503, {
        "content-type": "application/json",
        "cache-control": "no-store",
      })
      .end(req.method === "HEAD" ? undefined : JSON.stringify(report));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve(server));
  });
}

export interface WorkerLoopDeps {
  /**
   * Claims and runs at most one job. `ran` is false when the queue was empty or could not be
   * read; `ok` is false only when the queue could not be read.
   */
  processNext: () => Promise<{ ran: boolean; ok: boolean }>;
  maintenance: () => Promise<void>;
  deliverEmails: () => Promise<void>;
  isStopping: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  log: (message: string) => void;
  health: WorkerHealth;
}

export interface WorkerLoopOptions {
  once: boolean;
  /** Stop claiming new jobs after this many seconds; the current job finishes first. */
  maxSeconds: number | null;
  pollMs: number;
  maintenanceMs: number;
  emailMs: number;
}

/**
 * The worker's main loop. Continuous mode polls until stopped; `once` drains the queue and
 * exits; a time budget (`maxSeconds`) bounds either mode so a scheduler can run the worker as
 * a job with a known maximum duration. A job is never interrupted: on a stop signal or when the
 * budget runs out, the current job finishes and no new job is claimed.
 */
export async function runWorkerLoop(deps: WorkerLoopDeps, opts: WorkerLoopOptions) {
  const now = deps.now ?? Date.now;
  const deadline = opts.maxSeconds === null ? null : now() + opts.maxSeconds * 1000;
  let lastMaintenance = -Infinity;
  let lastEmail = -Infinity;
  let jobs = 0;
  const outOfTime = () => deadline !== null && now() >= deadline;

  while (!deps.isStopping()) {
    if (outOfTime()) {
      deps.log("time budget reached; not claiming new jobs");
      break;
    }
    if (now() - lastEmail >= opts.emailMs) {
      await deps.deliverEmails();
      lastEmail = now();
    }
    if (now() - lastMaintenance >= opts.maintenanceMs) {
      await deps.maintenance();
      lastMaintenance = now();
    }
    deps.health.cycleStarted(now());
    const result = await deps.processNext();
    deps.health.cycleFinished(result.ok, now());
    if (result.ran) {
      jobs++;
      continue;
    }
    if (opts.once || deps.isStopping()) break;
    await deps.sleep(opts.pollMs);
  }
  // Emails queued by the jobs of a bounded run are delivered before it exits.
  if (opts.once || deadline !== null) await deps.deliverEmails();
  return { jobs };
}
