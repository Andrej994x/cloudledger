import { describe, expect, it } from "vitest";
import {
  directorySummary,
  groupKindText,
  type DirectoryCapabilities,
  type DirectoryName,
} from "@/lib/domain/directory";
import {
  directoryEmptyText,
  directoryRead,
  directoryReadText,
  disconnectedText,
  principalName,
} from "@/lib/domain/directory-read";
import type { CapabilityStatus, GraphConnection } from "@/lib/domain/types";

/**
 * The states of plan 6.2 and the name rules of plan 5.4: a count or "none" exists only for a
 * complete read, an older read keeps its date, and a name is shown only for a certain match.
 */
const NOW = new Date("2026-12-24T12:00:00Z");
const STALE = 48;
const graph = (
  capabilities: Record<string, CapabilityStatus>,
  over: Partial<GraphConnection> = {},
) =>
  ({
    id: "g1",
    externalTenantId: "t-1",
    status: "active",
    disconnectedAt: null,
    capabilities,
    ...over,
  }) as unknown as GraphConnection;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
const readOf = (s?: CapabilityStatus, type: "user" | "group" = "group") =>
  directoryRead(
    graph(s ? { [type === "group" ? "directory_groups" : "directory_users"]: s } : {}),
    type,
    NOW,
    STALE,
  );

describe("state of the connection", () => {
  const all = (s: CapabilityStatus): DirectoryCapabilities => ({
    directory_users: s,
    directory_groups: s,
    directory_applications: s,
    directory_service_principals: s,
  });
  it("four failed reads are tried again; only four refusals stop the schedule", () => {
    expect(directorySummary(all({ status: "error", checkedAt: at(1) })).status).toBe("degraded");
    expect(directorySummary(all({ status: "missing_permission" })).status).toBe("error");
    expect(
      directorySummary({
        ...all({ status: "missing_permission" }),
        directory_users: { status: "error" },
      }).status,
    ).toBe("degraded");
    expect(directorySummary(all({ status: "available" })).status).toBe("active");
  });
});

describe("type of a group", () => {
  it.each([
    [{ groupTypes: ["Unified"], securityEnabled: false, mailEnabled: true }, "Microsoft 365"],
    [{ groupTypes: [], securityEnabled: true, mailEnabled: false }, "Security"],
    [{ groupTypes: [], securityEnabled: true, mailEnabled: true }, "Security, Mail-enabled"],
    [{ groupTypes: [], securityEnabled: false, mailEnabled: true }, "Distribution"],
    [{ groupTypes: [], securityEnabled: false, mailEnabled: false }, "No type"],
    // What Microsoft left out is never read as "no".
    [{ mailEnabled: true }, "Not returned"],
    [{ groupTypes: [], mailEnabled: true }, "Not returned"],
    [{ securityEnabled: true, mailEnabled: true }, "Security (not every property returned)"],
    [{}, "Not returned"],
  ])("%j is %s", (properties, text) => {
    expect(groupKindText(properties)).toBe(text);
  });
});

describe("state of one list", () => {
  it("connected but not read yet", () => {
    for (const r of [
      readOf(),
      readOf({ status: "available", source: "connection_check", checkedAt: at(1) }),
    ]) {
      expect(r).toMatchObject({ state: "not_read", hasCompleteRead: false, lastAttemptAt: null });
      expect(directoryReadText(r)).toBe("Connected. The first read has not finished.");
    }
  });

  it("read: complete with its date; an empty list names that date", () => {
    const r = readOf({ status: "available", checkedAt: at(2), lastCompleteAt: at(2) });
    expect(r).toMatchObject({ state: "complete", hasCompleteRead: true });
    expect(directoryReadText(r)).toBeNull();
    expect(directoryEmptyText(r)).toMatch(/^Microsoft returned no groups on .*2026/);
  });

  it("no permission, never read: names the permission and who can grant it", () => {
    const r = readOf({ status: "missing_permission", message: "m", checkedAt: at(1) });
    expect(r).toMatchObject({ state: "unavailable", denied: true, hasCompleteRead: false });
    expect(directoryReadText(r)).toContain("Group.ReadBasic.All");
    expect(directoryReadText(r)).toContain("Privileged Role Administrator or Global Administrator");
    expect(directoryReadText(r)).toContain("No groups were read yet.");
  });

  it("failed with older data: the data stays, with its date", () => {
    const r = readOf({
      status: "error",
      message: "Microsoft Graph had a temporary service problem (HTTP 503)",
      checkedAt: at(1),
      lastCompleteAt: at(20),
    });
    expect(r).toMatchObject({ state: "outdated", hasCompleteRead: true, denied: false });
    expect(directoryReadText(r)).toMatch(/^The last read failed\. Showing data of .*2026/);
    expect(r.message).toContain("503");
  });

  it("a stopped connection: lists are not called complete, with its own reason and attempt", () => {
    const read = (capabilities: Record<string, CapabilityStatus>) =>
      directoryRead(
        graph(capabilities, {
          status: "error",
          statusMessage: "The client secret has expired",
          lastSyncAt: at(1),
        }),
        "group",
        NOW,
        STALE,
      );
    const older = read({
      directory_groups: { status: "available", checkedAt: at(20), lastCompleteAt: at(20) },
    });
    expect(older).toMatchObject({
      state: "outdated",
      hasCompleteRead: true,
      message: "The client secret has expired",
      lastAttemptAt: at(1),
      lastCompleteAt: at(20),
    });
    expect(directoryReadText(older)).toMatch(/^Synchronization is stopped .* Showing data of /);
    expect(read({})).toMatchObject({ state: "unavailable", hasCompleteRead: false });
    // A missing permission is the more useful reason and stays.
    expect(
      directoryReadText(read({ directory_groups: { status: "missing_permission" } })),
    ).toContain("Group.ReadBasic.All");
  });

  it("limited requests are named as such", () => {
    const r = readOf({ status: "error", checkedAt: at(1), waitUntil: at(-1) });
    expect(directoryReadText(r)).toContain("Microsoft Graph limited the requests.");
  });

  it("stale: older than the organization's threshold", () => {
    const r = readOf({ status: "available", checkedAt: at(100), lastCompleteAt: at(100) });
    expect(r.state).toBe("stale");
    expect(directoryReadText(r)).toMatch(/^Last complete read .* ago\.$/);
  });

  it("disconnected: until when the data is kept", () => {
    expect(disconnectedText(graph({}))).toBeNull();
    const text = disconnectedText(
      graph({}, { status: "disabled", disconnectedAt: "2026-12-01T10:00:00Z" }),
    )!;
    expect(text).toContain("no longer updated");
    expect(text).toMatch(/31 Dec 2026|Dec 31, 2026/);
    // Disconnected before this version: the date is not invented.
    expect(disconnectedText(graph({}, { status: "disabled" }))).toBe(
      "Disconnected. The data shown is no longer updated.",
    );
  });
});

describe("names of Azure RBAC principals (plan 5.4)", () => {
  const complete: CapabilityStatus = {
    status: "available",
    checkedAt: at(1),
    lastCompleteAt: at(1),
  };
  const all = {
    directory_users: complete,
    directory_groups: complete,
    directory_service_principals: complete,
  };
  const name = (over: Partial<DirectoryName> = {}): DirectoryName => ({
    connectionId: "g1",
    tenantId: "t-1",
    type: "user",
    objectId: "p-1",
    displayName: "Mila Adams",
    userPrincipalName: "mila@one.example",
    subType: null,
    lastSeenAt: at(1),
    notReturnedSince: null,
    ...over,
  });
  const look = (o: {
    type?: string | null;
    tenant?: string | null;
    graph?: GraphConnection[];
    names?: DirectoryName[];
  }) =>
    principalName(
      { id: "P-1", type: o.type === undefined ? "User" : o.type },
      { externalTenantId: o.tenant === undefined ? "T-1" : o.tenant },
      o.graph ?? [graph(all)],
      o.names ?? [name()],
      NOW,
      STALE,
    );

  it("certain match: tenant, type and id, whatever the letter case", () => {
    expect(look({})).toEqual({
      kind: "name",
      name: "Mila Adams",
      secondary: "mila@one.example",
      note: null,
      gone: false,
      object: { connectionId: "g1", type: "user", objectId: "p-1" },
    });
  });

  it.each([
    ["another type with the same id", { names: [name({ type: "group" })] }],
    ["another tenant with the same id", { names: [name({ tenantId: "t-2" })] }],
    ["another connection with the same id", { names: [name({ connectionId: "g2" })] }],
    [
      "an app registration with the same id",
      { type: "ServicePrincipal", names: [name({ type: "application" })] },
    ],
  ] as const)("%s is never used", (_what, o) => {
    const r = look(o as unknown as Parameters<typeof look>[0]);
    expect(r).toMatchObject({ kind: "id" });
    expect((r as { reason: string }).reason).toMatch(/^Not found in the last complete read/);
  });

  it.each([
    ["not connected at all", { graph: [] }, "Microsoft Graph is not connected"],
    [
      "connected for another tenant only",
      { graph: [graph(all, { externalTenantId: "t-9" })] },
      "Microsoft Graph is not connected for this tenant",
    ],
    ["Azure tenant unknown", { tenant: null }, "The tenant of the Azure connection is not known"],
    ["not read yet", { graph: [graph({})], names: [] }, "Users have not been read yet"],
    [
      "refused",
      {
        graph: [graph({ directory_users: { status: "missing_permission", checkedAt: at(1) } })],
        names: [],
      },
      "No permission to read users",
    ],
    [
      "failed before any complete read",
      { graph: [graph({ directory_users: { status: "error", checkedAt: at(1) } })], names: [] },
      "Users could not be read",
    ],
    [
      "no name returned",
      { names: [name({ displayName: null, userPrincipalName: null })] },
      "Microsoft returned no name",
    ],
    [
      "disconnected",
      { graph: [graph(all, { status: "disabled" })], names: [] },
      "Microsoft Graph is disconnected",
    ],
  ] as const)("%s: the id stays, with the reason", (_what, o, reason) => {
    const r = look(o as unknown as Parameters<typeof look>[0]);
    expect(r).toMatchObject({ kind: "id", reason });
    // None of these says that the principal is gone.
    expect((r as { cause: string }).cause).not.toBe("not_found");
  });

  it.each(["ForeignGroup", "Device", "AgentUser"])(
    "%s: a type Core does not read keeps the id and names the type, whatever the connection",
    (type) => {
      const reason = `Name not available: Microsoft lists the type as ${type}, and CloudLedger reads names only for users, groups and service principals`;
      // An object with the same id under another type is no match, and connecting changes nothing.
      expect(look({ type, names: [name({ type: "group" })] })).toEqual({
        kind: "id",
        reason,
        cause: "unsupported",
      });
      expect(look({ type, graph: [] })).toMatchObject({ kind: "id", reason });
    },
  );

  it("a principal without a type keeps the id and says so", () => {
    expect(look({ type: null })).toEqual({
      kind: "id",
      reason: "Name not available: Microsoft did not report the principal type",
      cause: "unsupported",
    });
  });

  it("an old name says when it was last seen", () => {
    for (const o of [
      { names: [name({ notReturnedSince: at(1), lastSeenAt: "2026-12-10T00:00:00Z" })] },
      { graph: [graph(all, { status: "disabled" })] },
      {
        graph: [
          graph({ directory_users: { status: "error", checkedAt: at(1), lastCompleteAt: at(9) } }),
        ],
      },
    ])
      expect((look(o) as { note: string }).note).toMatch(/^Last seen on .*2026/);
  });

  describe("why there is no name (F-04)", () => {
    const cause = (o: Parameters<typeof look>[0] & { createdOn?: string }) => {
      const r = principalName(
        { id: "P-1", type: "User", createdOn: o.createdOn },
        { externalTenantId: "T-1" },
        o.graph ?? [graph(all)],
        o.names ?? [],
        NOW,
        STALE,
      );
      return r.kind === "id" ? r.cause : r.kind;
    };
    it("only a current, complete list says that the principal is not there", () => {
      expect(cause({})).toBe("not_found");
      const old = { status: "available" as const, checkedAt: at(99), lastCompleteAt: at(99) };
      expect(cause({ graph: [graph({ directory_users: old })] })).toBe("incomplete");
      const failed = { status: "error" as const, checkedAt: at(1), lastCompleteAt: at(9) };
      expect(cause({ graph: [graph({ directory_users: failed })] })).toBe("incomplete");
      expect(cause({ graph: [graph({})] })).toBe("incomplete");
      expect(cause({ graph: [] })).toBe("not_connected");
    });
    it("an assignment newer than the read is not called missing", () => {
      expect(cause({ createdOn: at(0) })).toBe("incomplete");
      expect(cause({ createdOn: at(50) })).toBe("not_found");
    });
    it("an object the directory stopped returning keeps its name and is marked", () => {
      expect(look({ names: [name({ notReturnedSince: at(1) })] })).toMatchObject({ gone: true });
      expect(
        look({
          graph: [graph(all, { status: "disabled" })],
          names: [name({ notReturnedSince: at(1) })],
        }),
      ).toMatchObject({ kind: "name", gone: false });
    });
  });

  describe("after connecting the same directory again (C-17)", () => {
    const old = () => graph(all, { id: "g0", status: "disabled" });
    const fresh = (over: Record<string, CapabilityStatus> = {}) => graph(over, { id: "g1" });
    const stored = name({ connectionId: "g0", lastSeenAt: "2026-12-10T00:00:00Z" });

    it("the names of the earlier connection stay until the first complete read", () => {
      expect(look({ graph: [old(), fresh()], names: [stored] })).toMatchObject({
        name: "Mila Adams",
        note: expect.stringMatching(/^Last seen on .*2026/),
        object: { connectionId: "g0" },
      });
    });
    it("afterwards only the new one answers", () => {
      expect(look({ graph: [old(), fresh(all)], names: [stored] })).toMatchObject({
        kind: "id",
        cause: "not_found",
      });
    });
    it("never the name of another tenant", () => {
      const other = graph(all, { id: "g0", status: "disabled", externalTenantId: "t-9" });
      expect(
        look({ graph: [other, fresh()], names: [{ ...stored, tenantId: "t-9" }] }),
      ).toMatchObject({ kind: "id", reason: "Users have not been read yet" });
      // Also when the stored row claims the right tenant but its connection belongs to another.
      expect(look({ graph: [other, fresh()], names: [stored] })).toMatchObject({ kind: "id" });
    });
  });

  it("an active connection of the tenant wins over a disconnected one", () => {
    const old = graph(all, { id: "g0", status: "disabled" });
    expect(
      look({
        graph: [old, graph(all)],
        names: [name({ connectionId: "g0", displayName: "Old" }), name()],
      }),
    ).toMatchObject({ name: "Mila Adams" });
  });
});
