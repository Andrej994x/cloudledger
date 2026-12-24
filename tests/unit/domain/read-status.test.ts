import { describe, expect, it } from "vitest";
import {
  readReason,
  sourceRead,
  sourceReads,
  sourceReadsText,
  sourceReadText,
  THROTTLING_MESSAGE_PREFIX,
} from "@/lib/domain/read-status";
import type { Capability, CapabilityStatus } from "@/lib/domain/types";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { connection } from "../factories";

/** C7.3: short, confirmed statements about a read; Microsoft's own text stays unchanged. */
const NOW = new Date("2026-12-22T12:00:00Z");
const THROTTLED: CapabilityStatus = {
  status: "error",
  message: `${THROTTLING_MESSAGE_PREFIX}, HTTP 429). CloudLedger waited and retried`,
  checkedAt: "2026-12-22T09:15:00Z",
};
const read = (status?: CapabilityStatus, cap: Capability = "costs") =>
  sourceRead(
    connection({ displayName: "Prod", capabilities: status ? { [cap]: status } : {} }),
    cap,
    NOW,
    48,
  );

describe("the short reason", () => {
  it("restates what the stored result says", () => {
    const disabled = new AzureApiError(400, "SubscriptionCostDisabled");
    const cases: [CapabilityStatus, string][] = [
      [THROTTLED, "Azure limited the request."],
      [{ status: "missing_permission" }, "The connection does not have permission to read it."],
      [
        { status: disabled.capabilityStatus, message: disabled.message },
        "Microsoft reports that cost data is disabled for this subscription.",
      ],
      [
        { status: "partial", message: "HTTP 429 and HTTP 500" },
        "Only part of the data could be read.",
      ],
      [{ status: "error", message: "Azure answered HTTP 503" }, "Azure had a service problem."],
      [
        { status: "error", message: "Azure answered HTTP 400" },
        "Azure did not accept the request.",
      ],
    ];
    for (const [status, reason] of cases) expect(readReason(status)).toBe(reason);
  });
  it("names no cause it does not know", () => {
    expect(readReason({ status: "error", message: "something new" })).toBe(
      "The latest read failed.",
    );
    expect(readReason({ status: "error" })).toBe("The latest read failed.");
    // Several different codes: none is singled out.
    expect(readReason({ status: "error", message: "HTTP 400, then HTTP 503" })).toBe(
      "The latest read failed.",
    );
  });
  it("gives no reason when nothing failed or nothing was read", () => {
    expect(readReason({ status: "available" })).toBeNull();
    expect(readReason(undefined)).toBeNull();
    expect(readReason({ status: "error", source: "connection_check" })).toBeNull();
  });
});

describe("the read of one source", () => {
  it("never read: no time, no reason, no message", () => {
    expect(read()).toMatchObject({
      state: "not_read",
      reason: null,
      message: null,
      lastAttemptAt: null,
      lastCompleteAt: null,
      hasCompleteRead: false,
    });
    expect(sourceReadText(read())).toBe("Cost data has not been read yet.");
  });
  it("failed: short text, the stored message unchanged, the attempt but no complete read", () => {
    const r = read(THROTTLED);
    expect(sourceReadText(r)).toBe(
      "Cost data is currently unavailable. Azure limited the request.",
    );
    expect(sourceReadText(r)).not.toMatch(/HTTP|429|cost_/);
    expect(r).toMatchObject({
      state: "unavailable",
      message: THROTTLED.message,
      lastAttemptAt: "2026-12-22T09:15:00Z",
      lastCompleteAt: null,
    });
  });
  it("a later failure keeps the last attempt and the last complete read apart", () => {
    const r = read({ ...THROTTLED, lastCompleteAt: "2026-12-21T08:00:00Z" });
    expect(r).toMatchObject({
      state: "outdated",
      hasCompleteRead: true,
      lastAttemptAt: "2026-12-22T09:15:00Z",
      lastCompleteAt: "2026-12-21T08:00:00Z",
    });
    expect(sourceReadText(r)).toMatch(
      /as of the last complete read, .*21.*The latest attempt did not complete\./,
    );
  });
  it("stale: says when and how long ago", () => {
    const r = read({ status: "available", lastCompleteAt: "2026-12-17T12:00:00Z" });
    expect(r.state).toBe("stale");
    expect(sourceReadText(r)).toMatch(
      /^Cost data is stale: last complete read .* \(5 days ago\)\.$/,
    );
  });
  it("a complete current read needs no sentence", () => {
    const r = read({ status: "available", lastCompleteAt: "2026-12-22T11:00:00Z" });
    expect(r.state).toBe("complete");
    expect(sourceReadText(r)).toBeNull();
  });
});

describe("several connections", () => {
  const conn = (id: string, costs?: CapabilityStatus) =>
    connection({ id, displayName: id, capabilities: costs ? { costs } : {} });
  it("counts the incomplete ones and says how", () => {
    const reads = sourceReads(
      [
        conn("a", { status: "available", lastCompleteAt: "2026-12-22T11:00:00Z" }),
        conn("b", THROTTLED),
        conn("c"),
      ],
      "costs",
      NOW,
      48,
    );
    expect(sourceReadsText(reads)).toBe(
      "Cost data is not complete for 2 of 3 connections: 1 unavailable, 1 not read yet.",
    );
  });
  it("one shared reason is said once", () => {
    const reads = sourceReads([conn("a", THROTTLED), conn("b", THROTTLED)], "costs", NOW, 48);
    expect(sourceReadsText(reads)).toBe(
      "Cost data is currently unavailable. Azure limited the request. This applies to all 2 connections.",
    );
  });
  it("leaves out a connection the customer disabled", () => {
    const off = connection({ id: "off", status: "disabled", capabilities: { costs: THROTTLED } });
    expect(sourceReads([off], "costs", NOW, 48)).toEqual([]);
  });
});
