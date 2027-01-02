import { describe, expect, it } from "vitest";
import {
  actionCoverage,
  hasOlderSources,
  hasUnreadSources,
  noActionsText,
  notInRoleText,
} from "@/lib/domain/action-coverage";
import type { CapabilityStatus, Connection, GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/** C-04: "no open items" is said only for what was read, may be seen and could be loaded. */
const now = new Date("2026-12-30T12:00:00Z");
const read: CapabilityStatus = {
  status: "available",
  checkedAt: "2026-12-30T11:00:00Z",
  lastCompleteAt: "2026-12-30T11:00:00Z",
};
const AZURE = ["defender", "advisor", "monitor_alerts", "resource_health", "service_health"];
const azure = (over: Partial<Connection> = {}) =>
  ({
    id: "a1",
    provider: "azure",
    displayName: "Azure production",
    status: "active",
    capabilities: Object.fromEntries(AZURE.map((k) => [k, read])),
    ...over,
  }) as unknown as Connection;
const graph = (over: Partial<GraphConnection> = {}) =>
  ({
    id: "g1",
    provider: "microsoft_graph",
    clientId: "c1",
    displayName: "Contoso Entra ID",
    status: "active",
    statusMessage: null,
    lastSyncAt: null,
    capabilities: { directory_applications: read, directory_service_principals: read },
    ...over,
  }) as unknown as GraphConnection;
const coverage = (over: Partial<Parameters<typeof actionCoverage>[0]> = {}, role: Role = "owner") =>
  actionCoverage({
    connections: [azure()],
    graphConnections: [graph()],
    failedLists: [],
    can: (p) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(p),
    now,
    staleAfterHours: 48,
    ...over,
  });

describe("what an empty Action Center may say", () => {
  it("everything read, for a role that includes everything: no open items", () => {
    const c = coverage();
    expect(hasUnreadSources(c)).toBe(false);
    expect(noActionsText(c)).toEqual({
      title: "No open items",
      description:
        "No open Microsoft records, crossed budget thresholds, failed syncs or expiring credentials.",
    });
  });

  it.each<[string, Partial<GraphConnection>["capabilities"], string]>([
    ["never read", {}, "not_read"],
    [
      "refused by Microsoft",
      {
        directory_applications: { status: "missing_permission", checkedAt: read.checkedAt },
        directory_service_principals: { status: "missing_permission", checkedAt: read.checkedAt },
      },
      "unavailable",
    ],
  ])("application lists %s: unknown, never none", (_what, capabilities, state) => {
    const c = coverage({ graphConnections: [graph({ capabilities })] });
    expect(c.directories.map((d) => [d.connection, d.read.type, d.read.state])).toEqual([
      ["Contoso Entra ID (Microsoft Graph)", "application", state],
      ["Contoso Entra ID (Microsoft Graph)", "service_principal", state],
    ]);
    expect(noActionsText(c).title).toBe("No open items in the data read so far");
    expect(noActionsText(c).description).toContain("no complete read yet");
  });

  it("one directory of several without a read is enough", () => {
    const c = coverage({
      graphConnections: [graph(), graph({ id: "g2", displayName: "Second", capabilities: {} })],
    });
    expect(new Set(c.directories.map((d) => d.connection))).toEqual(
      new Set(["Second (Microsoft Graph)"]),
    );
  });

  it("an Azure source without a complete read", () => {
    const c = coverage({ connections: [azure({ capabilities: { defender: read } })] });
    expect(c.azure.map((r) => r.capability)).not.toContain("defender");
    expect(c.azure).toHaveLength(4);
    expect(noActionsText(c).title).toBe("No open items in the data read so far");
  });

  it("expired credentials that could not be loaded are named with their directory", () => {
    const c = coverage({ failedLists: [{ connectionId: "g1", type: "application" }] });
    expect(hasUnreadSources(c)).toBe(true);
    expect(noActionsText(c).description).toBe(
      "Expired credentials could not be loaded for app registrations of Contoso Entra ID (Microsoft Graph).",
    );
  });

  it("Microsoft Graph not connected: complete for Azure, and credentials are not included", () => {
    const c = coverage({ graphConnections: [] });
    expect(c.graph).toBe("none");
    expect(noActionsText(c)).toMatchObject({
      title: "No open items",
      description: expect.stringMatching(/application credentials are not included\.$/),
    });
  });

  it("only a disconnected directory: no longer updated, not 'not connected'", () => {
    const c = coverage({ graphConnections: [graph({ status: "disabled", capabilities: {} })] });
    expect(c.directories).toEqual([]);
    expect(noActionsText(c)).toMatchObject({
      title: "No open items in the last data that was read",
      description: expect.stringContaining("is disconnected here"),
    });
  });

  it.each<[string, CapabilityStatus, string]>([
    [
      "a later read failed",
      { status: "error", checkedAt: "2026-12-30T11:30:00Z", lastCompleteAt: read.lastCompleteAt },
      "outdated",
    ],
    [
      "the last complete read is too old",
      {
        status: "available",
        checkedAt: "2026-12-20T11:00:00Z",
        lastCompleteAt: "2026-12-20T11:00:00Z",
      },
      "stale",
    ],
  ])("%s: the empty list is about older data, for Azure and for a directory", (_w, old, state) => {
    const directory = coverage({
      graphConnections: [
        graph({
          capabilities: { directory_applications: old, directory_service_principals: read },
        }),
      ],
    });
    expect(directory.older.directories.map((d) => [d.read.type, d.read.state])).toEqual([
      ["application", state],
    ]);
    const cloud = coverage({
      connections: [
        azure({
          capabilities: { ...Object.fromEntries(AZURE.map((k) => [k, read])), defender: old },
        }),
      ],
    });
    expect(cloud.older.azure.map((r) => [r.capability, r.state])).toEqual([["defender", state]]);
    for (const c of [directory, cloud]) {
      expect(hasUnreadSources(c)).toBe(false);
      expect(hasOlderSources(c)).toBe(true);
      expect(noActionsText(c)).toEqual({
        title: "No open items in the last data that was read",
        description:
          "The data of some Microsoft sources is old or their latest read failed, so newer items can be missing.",
      });
    }
  });

  it("Azure not connected: nothing is claimed about it", () => {
    const c = coverage({ connections: [] });
    expect(noActionsText(c)).toMatchObject({
      title: "No open items in the data read so far",
      description: expect.stringContaining("Azure is not connected here"),
    });
  });

  it.each<[Role, RegExp]>([
    ["finance", /Defender for Cloud findings.*application credentials/],
    ["viewer", /application credentials/],
  ])("%s: what the role does not include is said, and nothing is called unread", (role, text) => {
    const c = coverage({ graphConnections: [graph({ capabilities: {} })] }, role);
    expect(c.directories).toEqual([]);
    expect(notInRoleText(c)).toMatch(text);
    expect(noActionsText(c).title).toBe("No open items your role includes");
    expect(noActionsText(c).description).not.toContain("Microsoft Graph is not connected");
  });

  it("a role without costs is not told that no budget was crossed", () => {
    const can = (p: string) => p !== "costs.view";
    const text = noActionsText(coverage({ can })).description;
    expect(text).not.toContain("crossed budget thresholds");
    expect(text).toContain("does not include budgets");
  });
});
