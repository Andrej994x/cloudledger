import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildScript } from "../../scripts/lib/isolated-build.mjs";

// CX-B3-03: the isolated fixture's build step exits with the build's own status and keeps the
// end of the build log for diagnosis. Runs the generated script in bash on a temporary folder.
const dir = mkdtempSync(join(tmpdir(), "cl-isolated-build-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(command: string) {
  const script = buildScript({
    workdir: dir.replace(/\\/g, "/"),
    env: { NEXT_PUBLIC_EXAMPLE: "value" },
    command,
    log: "build.log",
  });
  return spawnSync("bash", ["-c", script], { encoding: "utf8" });
}

describe("isolated fixture build step", () => {
  it("propagates a failed build's exit status and shows its diagnostics", () => {
    const r = run(`node -e "console.error('compile error in app/page.tsx'); process.exit(3)"`);
    expect(r.status).toBe(3);
    expect(r.stdout).toContain("compile error in app/page.tsx");
    expect(r.stdout).toContain("build=3");
  });

  it("makes the fixture exit with the build's own status, as isolated-fixture up does", () => {
    // The outer failure path: the build step's result (a spawned bash, as `inRunner` spawns
    // docker exec) goes through exitOnBuildFailure in a separate node process.
    const lib = pathToFileURL(resolve(__dirname, "../../scripts/lib/isolated-build.mjs")).href;
    const program = `
      import { spawnSync } from "node:child_process";
      import { buildScript, exitOnBuildFailure } from ${JSON.stringify(lib)};
      const script = buildScript({
        workdir: ${JSON.stringify(dir.replace(/\\/g, "/"))},
        command: 'node -e "process.exit(3)"',
        log: "outer.log",
      });
      exitOnBuildFailure(spawnSync("bash", ["-c", script], { stdio: "inherit" }));
      console.log("isolation would continue");
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
      encoding: "utf8",
    });
    expect(r.status).toBe(3);
    expect(r.stdout).toContain("build=3");
    expect(r.stdout).not.toContain("isolation would continue");
    expect(r.stderr).toContain("application build failed (exit 3)");
  });

  it("succeeds when the build succeeds, with the public environment set", () => {
    const r = run(`node -e "console.log('built with', process.env.NEXT_PUBLIC_EXAMPLE)"`);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("built with value");
    expect(r.stdout).toContain("build=0");
  });
});
