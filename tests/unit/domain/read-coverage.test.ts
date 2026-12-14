import { describe, expect, it } from "vitest";
import {
  connectionRead,
  countLabel,
  readCoverage,
  readCoverageNote,
} from "@/lib/domain/read-coverage";
import type { CapabilityStatus } from "@/lib/domain/types";
import { connection } from "../factories";

const NOW = new Date("2026-12-15T12:00:00Z");
const HOURS = 48;
const read = (s: CapabilityStatus | undefined) => connectionRead(s, NOW, HOURS);
const withDefender = (id: string, defender: CapabilityStatus | undefined) =>
  connection({ id, capabilities: defender ? { defender } : {} });
const cover = (...cs: ReturnType<typeof withDefender>[]) =>
  readCoverage(cs, "defender", NOW, HOURS);

describe("read coverage (UI-1, UI-2; I-5)", () => {
  it("never treats the connect-time check as a read, whatever its status", () => {
    for (const status of ["available", "partial", "error", "missing_permission"] as const)
      expect(
        read({ status, checkedAt: "2026-12-11T14:12:53Z", source: "connection_check" }).outcome,
      ).toBe("not_collected");
    expect(read(undefined).outcome).toBe("not_collected");
    expect(read({ status: "unknown" }).outcome).toBe("not_collected");
  });

  it("names failed, incomplete and unavailable reads that never completed", () => {
    expect(read({ status: "error", checkedAt: "2026-12-15T10:00:00Z" }).outcome).toBe("failed");
    expect(read({ status: "partial", checkedAt: "2026-12-15T10:00:00Z" }).outcome).toBe(
      "incomplete",
    );
    expect(read({ status: "missing_permission" }).outcome).toBe("unavailable");
    expect(read({ status: "unsupported" }).outcome).toBe("unavailable");
  });

  it("counts a synchronization's available result as complete, with or without lastCompleteAt", () => {
    expect(read({ status: "available", checkedAt: "2026-12-15T10:00:00Z" })).toEqual({
      outcome: "complete",
      completeAt: "2026-12-15T10:00:00Z",
      stale: false,
      latestIncomplete: false,
    });
    expect(
      read({
        status: "available",
        checkedAt: "2026-12-15T10:00:00Z",
        lastCompleteAt: "2026-12-15T10:00:00Z",
      }).outcome,
    ).toBe("complete");
  });

  it("keeps an earlier complete read when the latest attempt failed, and says so", () => {
    expect(
      read({
        status: "error",
        checkedAt: "2026-12-15T10:00:00Z",
        lastCompleteAt: "2026-12-14T10:00:00Z",
      }),
    ).toEqual({
      outcome: "complete",
      completeAt: "2026-12-14T10:00:00Z",
      stale: false,
      latestIncomplete: true,
    });
  });

  it("marks a complete read older than the threshold as stale", () => {
    expect(
      read({
        status: "available",
        checkedAt: "2026-12-11T10:00:00Z",
        lastCompleteAt: "2026-12-11T10:00:00Z",
      }).stale,
    ).toBe(true);
  });

  it("shows zero only when every connection in scope has a complete read", () => {
    const done = withDefender("a", { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" });
    const never = withDefender("b", {
      status: "available",
      checkedAt: "2026-12-11T14:12:53Z",
      source: "connection_check",
    });
    expect(countLabel(0, cover(done))).toBeNull();
    expect(cover(done).zeroConfirmed).toBe(true);
    // Lab2 before its first synchronization: access checked, nothing read.
    expect(countLabel(0, cover(never))).toBe("Not read yet");
    expect(countLabel(0, cover(done, never))).toBe("Incomplete");
    expect(countLabel(0, cover())).toBe("No connection");
    expect(countLabel(0, cover(withDefender("c", { status: "error" })))).toBe("Read failed");
    expect(countLabel(0, cover(withDefender("d", { status: "partial" })))).toBe("Incomplete");
    expect(countLabel(0, cover(withDefender("e", { status: "missing_permission" })))).toBe(
      "Unavailable",
    );
  });

  it("always shows stored records, whatever the read state", () => {
    expect(countLabel(3, cover(withDefender("b", undefined)))).toBeNull();
    expect(countLabel(3, cover())).toBeNull();
  });

  it("leaves disabled connections out of scope", () => {
    const disabled = connection({ id: "x", status: "disabled", capabilities: {} });
    const done = withDefender("a", { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" });
    const c = readCoverage([done, disabled], "defender", NOW, HOURS);
    expect(c.total).toBe(1);
    expect(c.zeroConfirmed).toBe(true);
  });

  it("describes the reads behind a count", () => {
    const p = "Microsoft Defender for Cloud";
    expect(
      readCoverageNote(
        cover(withDefender("a", { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" })),
        p,
      ),
    ).toBeNull();
    expect(
      readCoverageNote(
        cover(withDefender("a", { status: "available", source: "connection_check" })),
        p,
      ),
    ).toBe("Microsoft Defender for Cloud not read yet");
    expect(readCoverageNote(cover(withDefender("a", { status: "error" })), p)).toBe(
      "Microsoft Defender for Cloud read failed; no complete read yet",
    );
    expect(
      readCoverageNote(
        cover(
          withDefender("a", {
            status: "partial",
            checkedAt: "2026-12-15T10:00:00Z",
            lastCompleteAt: "2026-12-11T10:00:00Z",
          }),
        ),
        p,
      ),
    ).toBe(
      "As of the last complete read: stale (older than the organization's threshold); latest Microsoft Defender for Cloud read did not complete",
    );
    expect(
      readCoverageNote(
        cover(
          withDefender("a", { status: "available", lastCompleteAt: "2026-12-15T10:00:00Z" }),
          withDefender("b", undefined),
          withDefender("c", { status: "error" }),
        ),
        p,
      ),
    ).toBe(
      "Complete Microsoft Defender for Cloud read for 1 of 3 connections (1 not read yet, 1 failed)",
    );
    expect(readCoverageNote(cover(), p)).toBe("No cloud connection in scope");
  });
});
