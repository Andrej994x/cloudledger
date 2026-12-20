// The application build step of the isolated fixture (scripts/isolated-fixture.mjs).
//
// The build output goes to a log file whose last lines are printed for diagnosis; the script
// then exits with the build's own status, so a failed build stops the fixture (CX-B3-03).

/**
 * @param {{ workdir: string, env?: Record<string, string>, command?: string, log?: string }} o
 * @returns {string} a bash script
 */
export function buildScript({ workdir, env = {}, command = "pnpm build", log = "/tmp/build.log" }) {
  const assignments = Object.entries(env)
    .map(([k, v]) => `${k}='${v}'`)
    .join(" ");
  return [
    `cd '${workdir}' || exit 1`,
    `env ${assignments} ${command} > '${log}' 2>&1`,
    "status=$?",
    `tail -n 40 '${log}'`,
    'echo "build=$status"',
    'exit "$status"',
  ].join("\n");
}

/**
 * Stops the fixture when the build step failed, with the build's own exit status (CX-B3-03).
 * A status outside 1–255 (killed by a signal, not started) exits with 1.
 *
 * @param {{ status: number | null, signal?: string | null }} result of the build step
 */
export function exitOnBuildFailure(result) {
  if (result.status === 0) return;
  const status = result.status;
  const code = Number.isInteger(status) && status > 0 && status < 256 ? status : 1;
  console.error(
    `isolated-fixture: application build failed (exit ${status ?? result.signal ?? "unknown"})`,
  );
  process.exit(code);
}
