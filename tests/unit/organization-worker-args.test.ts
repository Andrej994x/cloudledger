import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  organizationWorkerDatabaseUrl,
  parseOrganizationWorkerArgs,
} from "@/lib/sync/organization-worker";

const ORG = "5c09ed00-0000-4000-8000-000000000001";

describe("the development worker of one organization: arguments and environment", () => {
  it("accepts a command with exactly one organization id", () => {
    expect(parseOrganizationWorkerArgs(["start", "--organization", ORG.toUpperCase()])).toEqual({
      command: "start",
      organizationId: ORG,
      once: false,
    });
    expect(parseOrganizationWorkerArgs(["--", "start", `--organization=${ORG}`, "--once"])).toEqual(
      { command: "start", organizationId: ORG, once: true },
    );
    for (const command of ["status", "stop"])
      expect(parseOrganizationWorkerArgs([command, "--organization", ORG])).toMatchObject({
        command,
        organizationId: ORG,
      });
  });

  it.each([
    [[], /must be start, status or stop/],
    [["--organization", ORG], /must be start, status or stop/],
    [["run", "--organization", ORG], /must be start, status or stop/],
    [["start"], /--organization <organization id> is required/],
    [["start", "--organization"], /is required/],
    [["start", "--organization", ""], /is required/],
    [["start", "--organization="], /is required/],
    [["start", "--organization", "My Organization"], /must be the organization's id/],
    [["start", "--organization", ORG.slice(1)], /must be the organization's id/],
    [["start", "--organization", `${ORG}' or true`], /must be the organization's id/],
    [["start", "--organization", ORG, "--organization", ORG], /Unknown or repeated/],
    [["start", "--organisation", ORG], /Unknown or repeated/],
    [["start", "--scope-connection", ORG], /Unknown or repeated/],
    [["status", "--organization", ORG, "--once"], /Unknown or repeated/],
  ])("refuses %j", (argv, message) => {
    expect(() => parseOrganizationWorkerArgs(argv)).toThrow(message);
  });

  const local = {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    SUPABASE_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  };
  it("accepts only a developer machine with a database on it", () => {
    expect(organizationWorkerDatabaseUrl(local)).toBe(local.SUPABASE_DB_URL);
    for (const [change, message] of [
      [{ NODE_ENV: "production" }, /NODE_ENV=production/],
      [{ NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid" }, /NEXT_PUBLIC_SUPABASE_URL/],
      [{ SUPABASE_DB_URL: undefined }, /SUPABASE_DB_URL must be set/],
      [{ SUPABASE_DB_URL: "postgresql://u:p@db.example.invalid/x" }, /must point at this machine/],
    ] as const)
      expect(() => organizationWorkerDatabaseUrl({ ...local, ...change })).toThrow(message);
  });

  it("the script exits with 2 before any call when the organization is missing or malformed", () => {
    for (const argv of [["start"], ["start", "--organization", "not-an-id"]]) {
      const r = spawnSync(
        process.execPath,
        ["--import", "tsx", "--conditions=react-server", "scripts/dev-worker.ts", ...argv],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH ?? "",
            SYSTEMROOT: process.env.SYSTEMROOT ?? "",
            ...local,
            // Nothing listens here: any call would fail with another message and exit code.
            NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
            SUPABASE_DB_URL: "postgresql://postgres@127.0.0.1:9/postgres",
          } as unknown as NodeJS.ProcessEnv,
        },
      );
      expect(r.stderr).toMatch(/refused: --organization/);
      expect(r.status).toBe(2);
    }
  }, 60_000);
});
