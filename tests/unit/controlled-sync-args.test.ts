import { describe, expect, it } from "vitest";
import { parseControlledArgs } from "@/lib/sync/controlled-sync";

const C = "11111111-2222-4333-8444-555555555555";
const J = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const O = "bbbbbbbb-1111-4222-8333-444444444444";
const K = "cccccccc-1111-4222-8333-444444444444";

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

  const LIST = ["--subscriptions-only", "--organization", O, "--client", K];
  it("reads only the subscription list for exactly one organization, client, connection and job", () => {
    const expected = {
      connectionId: C,
      jobId: J,
      preflight: false,
      list: { organizationId: O, clientId: K },
    };
    expect(parseControlledArgs([...LIST, "--connection", C, "--job", J])).toEqual(expected);
    expect(parseControlledArgs(["--connection", C, "--job", J, "--preflight", ...LIST])).toEqual({
      ...expected,
      preflight: true,
    });
    // Without the flag the command stays the Full Sync it was.
    expect(parseControlledArgs(["--connection", C, "--job", J])).not.toHaveProperty("list");
  });
  it.each([
    [["--subscriptions-only", "--connection", C, "--job", J]],
    [["--subscriptions-only", "--organization", O, "--connection", C, "--job", J]],
    [["--subscriptions-only", "--client", K, "--connection", C, "--job", J]],
    [[...LIST, "--connection", C]],
    [[...LIST, "--job", J]],
    [[...LIST, "--subscriptions-only", "--connection", C, "--job", J]],
    [[...LIST, "--client", K, "--connection", C, "--job", J]],
    [["--subscriptions-only", "--organization", "x", "--client", K, "--connection", C, "--job", J]],
    [["--subscriptions-only", "--organization", O, "--client", "", "--connection", C, "--job", J]],
    [["--organization", O, "--client", K, "--connection", C, "--job", J]],
    [["--client", K, "--connection", C, "--job", J]],
  ])("refuses %j", (argv) => {
    expect(() => parseControlledArgs(argv)).toThrow();
  });
});
