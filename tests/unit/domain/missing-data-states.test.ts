import { describe, expect, it } from "vitest";
import { tileCount } from "@/features/shared/tile-count";
import { mapFactsNotice } from "@/features/map/map-facts";
import { connectionsLookup } from "@/features/shared/connections-lookup";
import type { CapabilityStatus, Connection } from "@/lib/domain/types";
import { connection } from "../factories";

const available: CapabilityStatus = { status: "available", checkedAt: "2026-12-21T06:00:00Z" };
const missing: CapabilityStatus = {
  status: "missing_permission",
  checkedAt: "2026-12-21T06:00:00Z",
  message: "Reader is not assigned",
};
const a = connection({ id: "a", displayName: "A", capabilities: { monitor_alerts: available } });
const b = connection({ id: "b", displayName: "B", capabilities: { monitor_alerts: missing } });

const ready = (data: Connection[]) => connectionsLookup({ data });

// IV-02: a dashboard count is never 0 for data that was not read or could not be loaded.
describe("tileCount", () => {
  it("a failed load is not available, never 0", () => {
    const t = tileCount(0, "monitor_alerts", ready([a]), "Azure Monitor alerts", new Error("boom"));
    expect(t.value).toBe("Not available");
    expect(t.hint).toMatch(/not a count of zero/);
  });
  it("a failed load hides a stale count as well", () => {
    expect(tileCount(3, "monitor_alerts", ready([a]), "x", new Error("boom")).value).toBe(
      "Not available",
    );
  });
  it("0 only when every connection read the source completely", () => {
    expect(tileCount(0, "monitor_alerts", ready([a]), "Azure Monitor alerts")).toEqual({
      value: "0",
      hint: null,
    });
  });
  it("0 with an unread connection is not available", () => {
    const t = tileCount(0, "monitor_alerts", ready([a, b]), "Azure Monitor alerts");
    expect(t.value).toBe("Not available");
    expect(t.hint).toBe("Read completely for 1 of 2 connections");
    // The connection is named in the details (C7.3).
    expect(t.reads?.filter((r) => r.state !== "complete").map((r) => r.connection)).toEqual(["B"]);
  });
  it("a count from some connections says so", () => {
    const t = tileCount(2, "monitor_alerts", ready([a, b]), "Azure Monitor alerts");
    expect(t.value).toBe("2");
    expect(t.hint).toBe("Read completely for 1 of 2 connections");
  });
  it("a number no complete read confirms is called stored earlier", () => {
    const t = tileCount(2, "monitor_alerts", ready([b]), "Azure Monitor alerts");
    expect(t.value).toBe("2");
    expect(t.hint).toMatch(/^Stored earlier, not a complete count\. ./);
  });
  it("never read and no connection are distinguished", () => {
    expect(tileCount(0, "monitor_alerts", ready([connection()]), "x").value).toBe("Not read yet");
    expect(tileCount(0, "monitor_alerts", ready([]), "x").value).toBe("—");
  });
  // D-1: loading, failed and genuinely absent connections are three different statements.
  it("states nothing while the connections load", () => {
    expect(tileCount(0, "monitor_alerts", connectionsLookup({}), "x")).toEqual({
      value: null,
      hint: null,
    });
  });
  it("failed connections are not available, never 'no connection'", () => {
    const t = tileCount(0, "monitor_alerts", connectionsLookup({ error: new Error("down") }), "x");
    expect(t.value).toBe("Not available");
    expect(t.hint).toMatch(/could not be loaded/);
  });
  it("only a finished empty read says there is no cloud connection", () => {
    expect(tileCount(0, "monitor_alerts", ready([]), "x").hint).toBe("No cloud connection");
  });
  it("connections already read stay usable when a refresh fails", () => {
    expect(connectionsLookup({ data: [a], error: new Error("refresh") }).state).toBe("ready");
  });
});

// IV-03: missing map badges are explained, never silent.
describe("mapFactsNotice", () => {
  const all = connection({
    capabilities: {
      locks: available,
      monitor_alerts: available,
      backup_items: available,
      impacted_resources: available,
    },
  });
  const visible = ["locks", "monitor_alerts", "backup_items", "impacted_resources"] as const;
  it("says when the badge records could not be loaded", () => {
    expect(mapFactsNotice(new Error("x"), [all], visible)).toMatch(/could not be loaded/);
  });
  it("names the sources not read completely", () => {
    const partial = connection({
      capabilities: { ...all.capabilities, backup_items: missing },
    });
    const n = mapFactsNotice(null, [partial], visible);
    expect(n).toMatch(/Azure Backup items/);
    expect(n).not.toMatch(/management locks/);
  });
  it("is silent only when every visible source was read", () => {
    expect(mapFactsNotice(null, [all], visible)).toBeNull();
    // A source the user may not see is not mentioned.
    const noLocks = connection({ capabilities: { ...all.capabilities, locks: missing } });
    expect(mapFactsNotice(null, [noLocks], ["monitor_alerts"])).toBeNull();
  });
  // CX-C2C6-03: connection states that could not be loaded make completeness unknown.
  it("mapFactsNotice warns when the connections could not be loaded", () => {
    const notice = mapFactsNotice(null, [], ["locks", "monitor_alerts"], new Error("down"));
    expect(notice).toMatch(/connections could not be loaded/);
    expect(notice).toMatch(/A missing badge does not mean/);
    // Without that error and without connections there is nothing to warn about.
    expect(mapFactsNotice(null, [], ["locks"])).toBeNull();
    // Nothing the user may see: no notice.
    expect(mapFactsNotice(null, [], [], new Error("down"))).toBeNull();
    // A badge-records error stays the stronger statement.
    expect(mapFactsNotice(new Error("x"), [], ["locks"], new Error("down"))).toMatch(
      /could not be loaded, so none are shown/,
    );
  });
});
