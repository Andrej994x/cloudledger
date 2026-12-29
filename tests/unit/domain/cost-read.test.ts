import { describe, expect, it } from "vitest";
import {
  AzureApiError,
  azureErrorMessage,
  AzureThrottledError,
} from "@/lib/cloud/providers/azure/transport";
import {
  connectionCostRead,
  costEmptyLabel,
  costEmptyText,
  costReadNote,
  costReadSummary,
  isThrottled,
  THROTTLING_MESSAGE_PREFIX,
} from "@/lib/domain/cost-read";
import type { CapabilityStatus, Subscription } from "@/lib/domain/types";
import { costReadForScope } from "@/features/shared/cost-read";
import { toConnection } from "@/lib/data/mappers";
import { connection } from "../factories";

const NOW = new Date("2026-12-15T12:00:00Z");
const H = 48;
const LAB2_THROTTLED: CapabilityStatus = {
  status: "error",
  message: azureErrorMessage(429, null),
  checkedAt: "2026-12-15T09:15:09Z",
};
const withCosts = (id: string, costs?: CapabilityStatus) =>
  connection({ id, displayName: id, capabilities: costs ? { costs } : {} });
const sum = (cs: ReturnType<typeof withCosts>[], uncovered = 0) =>
  costReadSummary(cs, { uncovered }, NOW, H);

describe("cost read state (F-01, CBD-31)", () => {
  it("presents a stored legacy 401 as a failed read and keeps its last complete time", () => {
    const costs = {
      status: "missing_permission",
      lastCompleteAt: "2026-12-14T08:00:00Z",
      message:
        "Azure did not accept the connection's credential (HTTP 401, InvalidAuthenticationToken).",
    };
    const mapped = toConnection({
      display_name: "A",
      capabilities: { costs },
    } as unknown as Parameters<typeof toConnection>[0]);
    expect(mapped.capabilities.costs).toMatchObject({
      status: "error",
      lastCompleteAt: costs.lastCompleteAt,
    });
    expect(connectionCostRead(mapped.capabilities.costs, NOW, H).latestAttempt).toBe("failed");
    expect(costs.status).toBe("missing_permission");
  });

  it("recognizes CloudLedger's own throttling messages", () => {
    expect(azureErrorMessage(429, null).startsWith(THROTTLING_MESSAGE_PREFIX)).toBe(true);
    expect(azureErrorMessage(529, null).startsWith(THROTTLING_MESSAGE_PREFIX)).toBe(true);
    expect(new AzureThrottledError(429, 60_000).message.startsWith(THROTTLING_MESSAGE_PREFIX)).toBe(
      true,
    );
    expect(isThrottled({ status: "error", message: azureErrorMessage(403, null) })).toBe(false);
    expect(isThrottled({ status: "error", waitUntil: "2026-12-15T13:00:00Z" })).toBe(true);
    expect(isThrottled({ ...LAB2_THROTTLED, source: "connection_check" })).toBe(false);
  });

  it("distinguishes never collected, failed, throttled, partial, unavailable and complete", () => {
    const state = (s?: CapabilityStatus) => connectionCostRead(s, NOW, H).state;
    expect(state(undefined)).toBe("never_collected");
    expect(state({ status: "unknown" })).toBe("never_collected");
    expect(state({ status: "available", source: "connection_check" })).toBe("never_collected");
    expect(state({ status: "error", message: azureErrorMessage(500, null) })).toBe("failed");
    expect(state(LAB2_THROTTLED)).toBe("throttled");
    expect(state({ status: "partial" })).toBe("partial");
    expect(state({ status: "missing_permission" })).toBe("unavailable");
    expect(state({ status: "unsupported" })).toBe("unavailable");
    expect(state({ status: "available", lastCompleteAt: "2026-12-15T08:00:00Z" })).toBe("complete");
  });

  it("keeps a complete read complete when a later attempt fails, and reports it", () => {
    const r = connectionCostRead(
      { ...LAB2_THROTTLED, lastCompleteAt: "2026-12-14T08:00:00Z" },
      NOW,
      H,
    );
    expect(r.state).toBe("complete");
    expect(r.latestAttempt).toBe("throttled");
    expect(r.stale).toBe(false);
    const s = sum([withCosts("a", { ...LAB2_THROTTLED, lastCompleteAt: "2026-12-14T08:00:00Z" })]);
    expect(s.complete).toBe(true);
    expect(costReadNote(s)).toMatch(
      /^Cost data is shown as of the last complete read, .*14.*2026.*The latest attempt did not complete\. Azure limited the request\.$/,
    );
  });

  it("marks stale complete reads", () => {
    const s = sum([
      withCosts("a", { status: "available", lastCompleteAt: "2026-12-10T08:00:00Z" }),
    ]);
    expect(s.stale).toBe(1);
    expect(costReadNote(s)).toContain("stale");
  });

  it("Lab2: a throttled read with no records is never 'no spend'", () => {
    const s = sum([withCosts("Lab2", LAB2_THROTTLED)], 1);
    expect(s.complete).toBe(false);
    expect(costEmptyLabel(s)).toBe("Cost read limited by Azure");
    const text = costEmptyText(s);
    expect(text).toBe("Cost data is currently unavailable. Azure limited the request.");
    // The transport's prefix covers HTTP 429 and 529: CloudLedger's own sentence names no status
    // code (CX-31-02); only the stored transport message does, unchanged in the details (C7.3).
    expect(text).not.toMatch(/HTTP 429|HTTP 529/);
    expect(s.connections[0]!.read.message).toBe(LAB2_THROTTLED.message);
    expect(text).not.toMatch(/no spend|free|returned no costs/i);
  });

  it("says 'None returned' only after a complete read of every connection and subscription", () => {
    const complete = withCosts("a", {
      status: "available",
      lastCompleteAt: "2026-12-15T08:00:00Z",
    });
    expect(costEmptyLabel(sum([complete]))).toBe("None returned");
    expect(costEmptyText(sum([complete]))).toBe(
      "Azure Cost Management returned no costs for this period and scope",
    );
    // A selected subscription without a complete cost history keeps the scope incomplete.
    expect(sum([complete], 1).complete).toBe(false);
    expect(costEmptyLabel(sum([complete], 1))).toBe("Incomplete cost data");
    // One of two connections not read.
    const s = sum([complete, withCosts("b")]);
    expect(costEmptyLabel(s)).toBe("Incomplete cost data");
    expect(costReadNote(s)).toBe(
      "Complete Azure Cost Management read for 1 of 2 connections (1 not read yet)",
    );
  });

  it("covers no connection, never collected and disabled connections", () => {
    expect(costEmptyLabel(sum([]))).toBe("No cloud connection");
    expect(costEmptyLabel(sum([withCosts("a")]))).toBe("Costs not read yet");
    const disabled = { ...withCosts("d", LAB2_THROTTLED), status: "disabled" as const };
    expect(sum([disabled]).total).toBe(0);
  });

  it("scopes to the subscription's connection and the client", () => {
    const a = { ...withCosts("a", LAB2_THROTTLED), clientId: "c1" };
    const b = {
      ...withCosts("b", { status: "available", lastCompleteAt: "2026-12-15T08:00:00Z" }),
      clientId: "c2",
    };
    const sub = (id: string, connectionId: string, clientId: string): Subscription => ({
      id,
      clientId,
      connectionId,
      provider: "azure",
      externalId: id,
      displayName: id,
      state: "Enabled",
      tenantId: null,
      isSelected: true,
      choice: "person",
      lastSyncAt: null,
      costHistoryFrom: connectionId === "b" ? "2026-11-01" : null,
      costCompleteAt: connectionId === "b" ? "2026-12-15T08:00:00Z" : null,
    });
    const subs = [sub("sa", "a", "c1"), sub("sb", "b", "c2")];
    expect(costReadForScope([a, b], subs, "sb", NOW, H).complete).toBe(true);
    expect(costReadForScope([a, b], subs, "sa", NOW, H).counts.throttled).toBe(1);
    expect(costReadForScope([a, b], subs, null, NOW, H, "c2").complete).toBe(true);
    expect(costReadForScope([a, b], subs, null, NOW, H).complete).toBe(false);
  });
});

describe("SubscriptionCostDisabled in the cost read state (C1-B3)", () => {
  const disabled = new AzureApiError(400, "SubscriptionCostDisabled");
  const status = (lastCompleteAt?: string): CapabilityStatus => ({
    status: disabled.capabilityStatus,
    message: disabled.message,
    checkedAt: "2026-12-15T09:00:00Z",
    ...(lastCompleteAt ? { lastCompleteAt } : {}),
  });

  it("without earlier data: unavailable, never 'None returned', Microsoft's code named", () => {
    const s = sum([withCosts("A", status())], 0);
    expect(s.complete).toBe(false);
    expect(costEmptyLabel(s)).toBe("Costs unavailable");
    const text = costEmptyText(s);
    expect(text).toContain("Microsoft reports that cost data is disabled for this subscription.");
    expect(s.connections[0]!.read.message).toContain("SubscriptionCostDisabled");
    expect(text).not.toMatch(/None returned|no spend|permission|role/i);
  });

  it("with earlier data: amounts stay as of the last complete read and the restriction is named", () => {
    const read = connectionCostRead(status("2026-12-14T08:00:00Z"), NOW, H);
    expect(read).toMatchObject({ state: "complete", latestAttempt: "unavailable" });
    expect(read.message).toContain("SubscriptionCostDisabled");
    const note = costReadNote(sum([withCosts("A", status("2026-12-14T08:00:00Z"))]));
    expect(note).toBeTruthy();
  });

  it("a later complete read clears the restriction (recovery)", () => {
    const recovered: CapabilityStatus = {
      status: "available",
      checkedAt: "2026-12-15T11:00:00Z",
      lastCompleteAt: "2026-12-15T11:00:00Z",
    };
    const s = sum([withCosts("A", recovered)]);
    expect(s.complete).toBe(true);
    expect(costReadNote(s)).toBeNull();
  });
});
