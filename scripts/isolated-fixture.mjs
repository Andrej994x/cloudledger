#!/usr/bin/env node
// Network-isolated acceptance fixture (C1-B3). Reuses the disposable test stack
// (scripts/test-stack.mjs) and moves it, with a runner container, onto an internal-only
// Docker network with no route out. Workers, the application and Chromium run in the runner;
// Microsoft is the loopback mock in tests/isolated. Usage and guarantees:
// docs/ISOLATED_TESTING.md.
//
//   node scripts/isolated-fixture.mjs image          build the runner image (needs network)
//   node scripts/isolated-fixture.mjs up             start stack, build app, isolate, verify
//   node scripts/isolated-fixture.mjs verify         repeat the isolation checks
//   node scripts/isolated-fixture.mjs sync           copy changed repository files in again
//   node scripts/isolated-fixture.mjs run <cmd...>   verify, then run <cmd> in the runner
//   node scripts/isolated-fixture.mjs copy-out <runner path> <host path>
//   node scripts/isolated-fixture.mjs down           remove runner and network, stop stack
//
// The runner gets no host mounts and no host environment: only the repository's tracked and
// unignored files (never .env*, never .test-stack/ or docs/audit/) and, after isolation, the
// disposable stack's generated settings file.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildScript, exitOnBuildFailure } from "./lib/isolated-build.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const PROJECT = process.env.TEST_STACK_PROJECT ?? "cloudledger-test";
const STACK_NET = `supabase_network_${PROJECT}`;
const NET = "cloudledger-isolated";
const RUNNER = "cloudledger-isolated-runner";
const SERVICES = ["db", "kong", "auth", "rest", "storage", "inbucket"].map(
  (s) => `supabase_${s}_${PROJECT}`,
);
const ENV_FILE = join(ROOT, ".test-stack", ".env.test");

function fail(message) {
  console.error(`isolated-fixture: ${message}`);
  process.exit(1);
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: opts.input ? undefined : "utf8",
    maxBuffer: 1 << 30,
    stdio: opts.inherit ? "inherit" : "pipe",
    shell: opts.shell ?? false,
    ...opts,
  });
  if (r.status !== 0 && !opts.allowFailure)
    fail(`${cmd} ${args.join(" ")} failed${r.stderr ? `: ${String(r.stderr).trim()}` : ""}`);
  return r;
}
const docker = (args, opts) => sh("docker", args, opts);
const out = (args) => String(docker(args).stdout).trim();

function imageTag() {
  const h = createHash("sha256");
  for (const f of ["package.json", "pnpm-lock.yaml", "tests/isolated/Dockerfile"])
    h.update(readFileSync(join(ROOT, f)));
  return `cloudledger-isolated:${h.digest("hex").slice(0, 12)}`;
}

function buildImage() {
  const tag = imageTag();
  if (docker(["image", "inspect", tag], { allowFailure: true }).status === 0) return tag;
  const ctx = mkdtempSync(join(tmpdir(), "cl-iso-"));
  for (const f of ["package.json", "pnpm-lock.yaml"]) copyFileSync(join(ROOT, f), join(ctx, f));
  copyFileSync(join(ROOT, "tests/isolated/Dockerfile"), join(ctx, "Dockerfile"));
  docker(["build", "-t", tag, ctx], { inherit: true });
  rmSync(ctx, { recursive: true, force: true });
  return tag;
}

function stack(args) {
  sh("node", ["scripts/test-stack.mjs", ...args], {
    inherit: true,
    env: { ...process.env, TEST_STACK_CAPTCHA: "off" },
  });
}

/** The repository files the runner gets: tracked and unignored, never settings or evidence. */
function sourceTar() {
  const files = String(sh("git", ["ls-files", "-z", "-co", "--exclude-standard"]).stdout)
    .split("\0")
    .filter(
      (f) =>
        f &&
        !/(^|\/)\.env/.test(f) &&
        !f.startsWith(".test-stack/") &&
        !f.startsWith("docs/audit/") &&
        !f.startsWith("node_modules/"),
    );
  return sh("tar", ["-cf", "-", "--null", "-T", "-"], {
    input: Buffer.from(files.join("\0") + "\0"),
  }).stdout;
}

function stackEnv() {
  const env = {};
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return env;
}

const inRunner = (script, opts = {}) =>
  docker(["exec", RUNNER, "bash", "-lc", script], { inherit: true, allowFailure: true, ...opts });

function networksOf(name) {
  return Object.keys(
    JSON.parse(out(["inspect", name, "--format", "{{json .NetworkSettings.Networks}}"])),
  );
}

/** Host-side checks, then the in-runner checks. Any violation stops the fixture. */
function verify() {
  const problems = [];
  const net = JSON.parse(out(["network", "inspect", NET, "--format", "{{json .}}"]));
  if (net.Internal !== true) problems.push(`${NET} is not internal`);
  for (const c of [...SERVICES, RUNNER]) {
    const nets = networksOf(c);
    if (nets.length !== 1 || nets[0] !== NET)
      problems.push(`${c} is on ${nets.join(", ") || "no network"}`);
  }
  const mounts = JSON.parse(out(["inspect", RUNNER, "--format", "{{json .Mounts}}"]));
  if (mounts.length) problems.push("the runner has mounts");
  if (problems.length) fail(`isolation check failed: ${problems.join("; ")}`);
  const r = inRunner("node tests/isolated/verify-isolation.mjs");
  if (r.status !== 0) fail("in-runner isolation check failed");
  process.stdout.write(
    `${`isolated-fixture: ${SERVICES.length} services and the runner only on ${NET}`}\n`,
  );
}

function down() {
  docker(["rm", "-f", RUNNER], { allowFailure: true });
  for (const c of SERVICES) {
    docker(["network", "connect", STACK_NET, c], { allowFailure: true });
    docker(["network", "disconnect", NET, c], { allowFailure: true });
  }
  docker(["network", "rm", NET], { allowFailure: true });
  sh("node", ["scripts/test-stack.mjs", "down"], { inherit: true, allowFailure: true });
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "image":
    process.stdout.write(`${buildImage()}\n`);
    break;
  case "up": {
    const image = buildImage();
    // A fresh stack start without CAPTCHA (Auth cannot reach Cloudflare once isolated).
    sh("node", ["scripts/test-stack.mjs", "down"], { inherit: true, allowFailure: true });
    stack(["up"]);
    stack(["run", "node", "-e", "0"]); // applies migrations and labels the database
    docker(["rm", "-f", RUNNER], { allowFailure: true });
    docker(["run", "-d", "--name", RUNNER, "--network", "bridge", image, "sleep", "infinity"]);
    inRunner("find /work -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +");
    docker(["cp", "-", `${RUNNER}:/work`], { input: sourceTar() });
    // The application is built before isolation, with public settings only and with the local
    // font stylesheets, so the build does not depend on reaching Google Fonts.
    const pub = {
      ...Object.fromEntries(
        Object.entries(stackEnv()).filter(([k]) => k.startsWith("NEXT_PUBLIC_")),
      ),
      NEXT_FONT_GOOGLE_MOCKED_RESPONSES: "/work/tests/isolated/fonts/google-fonts.cjs",
    };
    // Exits with the build's own status after printing the end of its log (CX-B3-03).
    exitOnBuildFailure(inRunner(buildScript({ workdir: "/work", env: pub })));
    // Isolate: the stack's six services and the runner leave every other network.
    docker(["network", "rm", NET], { allowFailure: true });
    docker([
      "network",
      "create",
      "--internal",
      "-o",
      "com.docker.network.bridge.gateway_mode_ipv4=isolated",
      NET,
    ]);
    for (const c of SERVICES) {
      docker(["network", "connect", NET, c]);
      docker(["network", "disconnect", STACK_NET, c]);
    }
    docker(["network", "connect", NET, RUNNER]);
    docker(["network", "disconnect", "bridge", RUNNER]);
    docker(["restart", `supabase_auth_${PROJECT}`, `supabase_kong_${PROJECT}`]);
    // Only now does the runner receive the stack's settings.
    const tmp = mkdtempSync(join(tmpdir(), "cl-iso-env-"));
    writeFileSync(join(tmp, ".env.test"), readFileSync(ENV_FILE));
    inRunner("mkdir -p /work/.test-stack");
    docker(["cp", join(tmp, ".env.test"), `${RUNNER}:/work/.test-stack/.env.test`]);
    rmSync(tmp, { recursive: true, force: true });
    docker([
      "exec",
      "-d",
      RUNNER,
      "bash",
      "-lc",
      `cd /work && node tests/isolated/forward.mjs ${PROJECT} > /tmp/forward.log 2>&1`,
    ]);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    verify();
    break;
  }
  case "verify":
    verify();
    break;
  case "sync":
    // Re-copies the repository files after a local change (the build is not repeated).
    docker(["cp", "-", `${RUNNER}:/work`], { input: sourceTar() });
    break;
  case "run": {
    if (!rest.length) fail("usage: run <command...>");
    verify();
    const cmd = rest.join(" ");
    const r = inRunner(
      `cd /work && set -a && . ./.test-stack/.env.test && set +a && export CLOUDLEDGER_ISOLATED=1 E2E_PORT=3000 && ${cmd}`,
    );
    process.exit(r.status ?? 1);
  }
  case "copy-out":
    docker(["cp", `${RUNNER}:${rest[0]}`, rest[1]], { inherit: true });
    break;
  case "down":
    down();
    break;
  default:
    fail("usage: image | up | verify | sync | run <command...> | copy-out <from> <to> | down");
}
