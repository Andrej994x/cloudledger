import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { graphLines, type GraphNumbers } from "@/features/connections/source-lines";
import { IDENTITY_CAPABILITIES, type IdentityCapability } from "@/lib/domain/directory";
import { latestNumbers, type NumberedJob } from "@/lib/domain/directory-read-numbers";
import type { CapabilityStatus, ConnectionSyncState, GraphConnection } from "@/lib/domain/types";
import { connection } from "../factories";

vi.mock("@/lib/data/workspace-context", () => ({
  useHref: () => (h: string) => h,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
const { SourcesTable } = await import("@/features/connections/sources-table");

/**
 * "Data sets" of a directory. Its numbers are stored apart from the jobs since C-16, and the
 * column showed a dash for every data set although they were there.
 */
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const at = hoursAgo(1);
const ok: CapabilityStatus = { status: "available", checkedAt: at, lastCompleteAt: at };
type Caps = Partial<Record<IdentityCapability, CapabilityStatus>>;
const all: Caps = Object.fromEntries(IDENTITY_CAPABILITIES.map((k) => [k, ok]));

const job = (
  id: string,
  hours: number,
  returned: Partial<Record<IdentityCapability, number>>,
  results: NumberedJob["capabilityResults"] = {},
): NumberedJob => ({
  id,
  finishedAt: hoursAgo(hours),
  capabilityResults: results,
  returned: new Map(Object.entries(returned)),
});
/** The state of the connection as the database gives it: results without numbers. */
const states = (
  last: Partial<Record<IdentityCapability, [string, "succeeded" | "partial" | "failed"]>>,
) =>
  ({
    connectionId: "g",
    active: [],
    lastFinished: null,
    capabilities: Object.fromEntries(
      Object.entries(last).map(([k, [jobId, status]]) => [
        k,
        { lastRead: { jobId, finishedAt: at, result: { status } } },
      ]),
    ),
  }) as ConnectionSyncState;

function show(
  numbers: GraphNumbers,
  capabilities: Caps = {},
  sync: ConnectionSyncState | null = states({}),
) {
  const c = {
    ...connection({ id: "g" }),
    provider: "microsoft_graph",
    capabilities: { ...all, ...capabilities },
  } as unknown as GraphConnection;
  return render(
    <SourcesTable
      noun="data set"
      staleAfterHours={48}
      lines={graphLines(c, sync, new Date(), 48, numbers)}
    />,
  );
}
const row = (k: IdentityCapability) => screen.getByTestId(`source-${k}`);
/** The cell of the wide table and the line of a narrow panel. */
const cell = (k: IdentityCapability) => within(row(k)).getAllByRole("cell", { hidden: true })[2]!;
const narrow = (k: IdentityCapability) => row(k).querySelector(".\\@lg\\:hidden")!.textContent!;
const details = (k: IdentityCapability) => {
  fireEvent.click(within(row(k)).getByRole("button", { name: /View details/ }));
  return screen.getByRole("dialog");
};

const COUNTS = Object.fromEntries(IDENTITY_CAPABILITIES.map((k, i) => [k, 11 + i])) as Record<
  IdentityCapability,
  number
>;

describe("numbers of the data sets of a directory", () => {
  it("each of the nine data sets shows what its latest read returned", () => {
    show(
      latestNumbers([job("j1", 1, COUNTS)]),
      {},
      states(
        Object.fromEntries(IDENTITY_CAPABILITIES.map((k) => [k, ["j1", "succeeded"] as const])),
      ),
    );
    expect(IDENTITY_CAPABILITIES).toHaveLength(9);
    for (const k of IDENTITY_CAPABILITIES) {
      expect(cell(k)).toHaveTextContent(new RegExp(`^${COUNTS[k]}$`));
      expect(narrow(k)).toContain(`${COUNTS[k]} records`);
    }
    expect(document.body).not.toHaveTextContent("—");
    // Another page counts differently, and the details say why.
    expect(details("directory_users")).toHaveTextContent(
      /Records11 users.*Identity can show a higher number/,
    );
  });

  it("zero is a number, and only after a complete read", () => {
    show(latestNumbers([job("j1", 1, { directory_groups: 0 })]));
    expect(cell("directory_groups")).toHaveTextContent(/^0$/);
    expect(narrow("directory_groups")).toContain("0 records");
    expect(details("directory_groups")).toHaveTextContent("Records0 groups");
  });

  it("a number that was not recorded is unknown, never a dash or a zero", () => {
    show({});
    for (const k of IDENTITY_CAPABILITIES) {
      expect(cell(k)).toHaveTextContent(/^Unknown$/);
      expect(narrow(k)).toContain("Records: unknown");
      expect(row(k)).not.toHaveTextContent(/\b0\b/);
    }
    expect(details("directory_users")).toHaveTextContent("RecordsNumber of records not recorded");
  });

  it.each<[string, CapabilityStatus, NumberedJob["capabilityResults"]]>([
    ["documented limits", { status: "partial", checkedAt: at, limitedAt: at }, {}],
    [
      "gaps",
      { status: "partial", checkedAt: at, message: "No answer for 2 groups" },
      { directory_group_members: { status: "partial" } },
    ],
  ])("members read with %s are a minimum", (_what, state, results) => {
    const { unmount } = show(
      latestNumbers([job("j1", 1, { directory_group_members: 27 }, results)]),
      { directory_group_members: state },
    );
    expect(cell("directory_group_members")).toHaveTextContent(/^At least 27$/);
    expect(narrow("directory_group_members")).toContain("At least 27 records");
    expect(details("directory_group_members")).toHaveTextContent("At least 27 group members");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /About this data/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "“At least”: records can be missing from that answer.",
    );
    unmount();
    // Nothing returned by such a read does not mean that there is nothing.
    show(latestNumbers([job("j1", 1, { directory_group_members: 0 }, results)]), {
      directory_group_members: state,
    });
    expect(cell("directory_group_members")).toHaveTextContent(/^None so far$/);
    expect(narrow("directory_group_members")).toContain("No records so far");
  });

  it("a read with limits never stands as the last complete one", () => {
    const limits: CapabilityStatus = { status: "partial", checkedAt: at, limitedAt: at };
    const date = () =>
      within(row("directory_group_members")).getAllByRole("cell", { hidden: true })[3]!;
    const { unmount } = show({}, { directory_group_members: limits });
    // The state beside the date says what kind of read it was.
    expect(date()).toHaveTextContent(/^1 hour ago$/);
    expect(row("directory_group_members")).toHaveTextContent("With limits");
    expect(row("directory_group_members")).not.toHaveTextContent(/complete/i);
    expect(narrow("directory_group_members")).toContain("1 hour ago");
    expect(details("directory_group_members")).toHaveTextContent(
      /Read with limits.* UTCLast complete readNone yet/,
    );
    unmount();
    // An earlier read without any limit keeps its own date.
    show({}, { directory_group_members: { ...limits, lastCompleteAt: hoursAgo(25) } });
    expect(date()).toHaveTextContent(/^1 hour ago$/);
    const both = details("directory_group_members").textContent!;
    const [limited, complete] = [/Read with limits(.*?) UTC/, /Last complete read(.*?) UTC/].map(
      (r) => r.exec(both)![1],
    );
    expect(complete).not.toBe(limited);
  });

  it("unavailable and never read stand without a number, whatever else is stored", () => {
    show(latestNumbers([job("j1", 1, COUNTS)]), {
      directory_groups: { status: "missing_permission", checkedAt: at },
      directory_group_members: undefined,
    });
    expect(cell("directory_groups")).toHaveTextContent(/^Unavailable$/);
    expect(cell("directory_group_members")).toHaveTextContent(/^Not read yet$/);
    for (const k of ["directory_groups", "directory_group_members"] as const)
      expect(row(k)).not.toHaveTextContent(/\d+ records|\b0\b/);
  });

  it("after a failed read the number of the earlier one stays, marked as such", () => {
    const jobs = [
      job("j2", 1, { directory_groups: 7 }, { directory_users: { status: "failed" } }),
      job("j1", 25, { directory_users: 41, directory_groups: 6 }),
    ];
    show(
      latestNumbers(jobs),
      { directory_users: { status: "error", checkedAt: at, lastCompleteAt: hoursAgo(25) } },
      states({ directory_users: ["j2", "failed"], directory_groups: ["j2", "succeeded"] }),
    );
    expect(cell("directory_users")).toHaveTextContent(/^41 \(earlier read\)$/);
    expect(narrow("directory_users")).toContain("41 records (earlier read)");
    expect(cell("directory_groups")).toHaveTextContent(/^7$/);
    expect(details("directory_users")).toHaveTextContent(
      /RecordsDid not complete\. Read of .* UTC: 41 users/,
    );
  });

  it("the number of an older read never passes as the one of a later successful read", () => {
    show(
      latestNumbers([job("j1", 25, { directory_users: 41 })]),
      {},
      states({ directory_users: ["j2", "succeeded"] }),
    );
    expect(cell("directory_users")).toHaveTextContent(/^Unknown$/);
  });

  it.each<[GraphNumbers, string]>([
    ["no_access", "No access"],
    ["failed", "Not loaded"],
    ["loading", "…"],
  ])("%s: said in words, without any number", (numbers, text) => {
    show(numbers, { directory_groups: { status: "missing_permission", checkedAt: at } });
    expect(cell("directory_users")).toHaveTextContent(text);
    // The state is part of the connection and no identity information.
    expect(cell("directory_groups")).toHaveTextContent("Unavailable");
    expect(row("directory_users")).not.toHaveTextContent(/\d+ records?/);
    fireEvent.click(screen.getByRole("button", { name: /About this data/ }));
    const note = "Your role does not include their number.";
    if (numbers === "no_access") expect(document.body).toHaveTextContent(note);
    else expect(document.body).not.toHaveTextContent(note);
  });
});
