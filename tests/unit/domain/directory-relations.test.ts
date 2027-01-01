import { describe, expect, it } from "vitest";
import { CAPABILITY_OF_RELATION, DIRECTORY_RELATIONS } from "@/lib/domain/directory";
import type { ReadableConnection } from "@/lib/domain/directory-read";
import { factsAge } from "@/lib/domain/directory-findings";
import { originText, relationLimitText, relationRead } from "@/lib/domain/directory-relations";
import type { CapabilityStatus } from "@/lib/domain/types";

/**
 * What may be said about owners, members and the like of a whole directory. After the first real
 * reads it said "Read completely" for members while every single group had a limit (D1).
 */
const NOW = new Date("2027-01-10T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const members = (s: CapabilityStatus | undefined): ReadableConnection => ({
  id: "g",
  status: "active",
  statusMessage: null,
  lastSyncAt: ago(1),
  capabilities: { directory_group_members: s },
});
const look = (s: CapabilityStatus | undefined) => relationRead(members(s), "group_member", NOW, 48);
const LIMITS =
  "Members can be missing: Microsoft leaves service principals out of the list of one group and does not return hidden members, and a list of more than 50,000 is not collected.";
const limited = (o: Partial<CapabilityStatus> = {}): CapabilityStatus => ({
  status: "partial",
  checkedAt: ago(1),
  limitedAt: ago(1),
  ...o,
});

describe("the state of a relation of a whole directory", () => {
  it.each<[string, CapabilityStatus | undefined, string, string | null]>([
    [
      "everything covered, no limit",
      { status: "available", checkedAt: ago(1), lastCompleteAt: ago(1) },
      "complete",
      null,
    ],
    ["everything covered, with a limit", limited(), "limited", LIMITS],
    [
      "some objects without an answer, besides the limit",
      limited({ message: "Microsoft Graph gave no answer for some objects", limitedAt: ago(30) }),
      "partial",
      `Microsoft Graph gave no answer for some objects. ${LIMITS}`,
    ],
    [
      "the same, and long ago",
      limited({ message: "No answer", checkedAt: ago(90), limitedAt: undefined }),
      "partial",
      "Last read 06 Jan 2027, 18:00 UTC. No answer.",
    ],
    [
      "a read with limits that is old",
      limited({ checkedAt: ago(90), limitedAt: ago(90) }),
      "stale",
      `Last read 06 Jan 2027, 18:00 UTC. ${LIMITS}`,
    ],
    [
      "a failure after a read with limits",
      limited({ status: "error", message: "HTTP 503", limitedAt: ago(20) }),
      "outdated",
      `The last read of group members failed. Showing data of 09 Jan 2027, 16:00 UTC. ${LIMITS}`,
    ],
    [
      "refused, nothing read yet",
      { status: "missing_permission", checkedAt: ago(1) },
      "unavailable",
      "Microsoft refused access. Needed: Group.ReadBasic.All.",
    ],
    [
      "not read since the upgrade",
      undefined,
      "not_read",
      "Read with the next synchronization. No new permission is needed.",
    ],
  ])("%s", (_what, status, state, text) => {
    expect(look(status)).toMatchObject({ state, text });
  });

  it("only a read without any limit has a date as a complete one", () => {
    expect(look(limited())).toMatchObject({ lastCompleteAt: null, limitedAt: ago(1) });
    expect(look(limited({ lastCompleteAt: ago(200) }))).toMatchObject({
      state: "limited",
      lastCompleteAt: ago(200),
      limitedAt: ago(1),
    });
    // A later complete read replaces the limits.
    const whole = { status: "available", checkedAt: ago(1), lastCompleteAt: ago(1) } as const;
    expect(look({ ...whole, limitedAt: ago(9) })).toMatchObject({
      state: "complete",
      text: null,
      limitedAt: null,
    });
  });

  it("no state with a limit is ever 'complete', for any relation", () => {
    for (const r of DIRECTORY_RELATIONS)
      for (const status of ["available", "partial", "error"] as const)
        for (const message of [undefined, "No answer"])
          // Of the same moment as a complete read, the limit decides.
          for (const lastCompleteAt of [undefined, ago(200), ago(1)]) {
            const c = members(undefined);
            c.capabilities = {
              [CAPABILITY_OF_RELATION[r]]: limited({ status, message, lastCompleteAt }),
            };
            const read = relationRead(c, r, NOW, 48);
            expect(read.state).not.toBe("complete");
            expect(read.text).toMatch(/can be missing/);
          }
  });

  it("names every documented limit and no number of the directory: a connection is seen without identity.view", () => {
    for (const r of DIRECTORY_RELATIONS)
      expect(relationLimitText(r).replace("50,000", "")).not.toMatch(/\d/);
    expect(relationLimitText("group_member")).toBe(LIMITS);
    expect(relationLimitText("application_owner")).toBe(
      "Entries can be missing: a list of more than 50,000 is not collected.",
    );
  });

  it("numbers made of a read with limits are as old as that read, not older", () => {
    expect(factsAge([], "group_member", members(limited()), NOW, 48)).toBeNull();
    expect(factsAge([], "group_member", members(limited({ limitedAt: ago(90) })), NOW, 48)).toMatch(
      /^Data of 06 Jan 2027, 18:00 UTC/,
    );
  });
});

describe("what the origin of an application means", () => {
  it("an application Microsoft lists is not said to be registered in its two directories", () => {
    const of = (owner: string | undefined) =>
      originText({ origin: "microsoft", properties: { appOwnerOrganizationId: owner } as never });
    expect(of("f8cdef31-a31e-4b4a-93e4-5f571e91255a")).toMatch(/^Registered in one of Microsoft's/);
    expect(of("00000000-0000-4000-8000-0000000000aa")).toMatch(
      /publishes this application ID.*not one of the two it documents/,
    );
    expect(of(undefined)).toMatch(/publishes this application ID.*did not return the organization/);
  });
});
