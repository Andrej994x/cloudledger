import { describe, expect, it } from "vitest";
import { parseControlledArgs } from "@/lib/sync/controlled-sync";

const C = "11111111-2222-4333-8444-555555555555";
const J = "66666666-7777-4888-8999-aaaaaaaaaaaa";

// PL-02: the controlled Full Sync command takes exactly one connection and one job.
describe("parseControlledArgs", () => {
  it("accepts one connection and one job, with an optional preflight", () => {
    expect(parseControlledArgs(["--connection", C, "--job", J])).toEqual({
      connectionId: C,
      jobId: J,
      preflight: false,
    });
    expect(parseControlledArgs(["--job", J, "--connection", C, "--preflight"]).preflight).toBe(
      true,
    );
  });
  it.each([
    [[]],
    [["--connection", C]],
    [["--job", J]],
    [["--connection", "not-a-uuid", "--job", J]],
    [["--connection", C, "--job", J, "--job", J]],
    [["--connection", C, "--job", J, "--once"]],
    [["--connection", C, "--job", J, "--preflight", "--preflight"]],
    [["--connection", C, "--job"]],
  ])("refuses %j", (argv) => {
    expect(() => parseControlledArgs(argv)).toThrow();
  });
});
