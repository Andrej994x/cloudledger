// The application build step of the isolated fixture (scripts/isolated-fixture.mjs).
//
// The build output goes to a log file whose last lines are printed for diagnosis; the script
// then exits with the build's own status, so a failed build stops the fixture (CX-C1-R3).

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
