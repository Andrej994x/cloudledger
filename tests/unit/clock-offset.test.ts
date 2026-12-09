import { describe, expect, it } from "vitest";
import {
  assessClock,
  CLOCK_DRIFT_LIMIT_SECONDS,
  median,
  offsetSeconds,
  parseHttpDate,
} from "@/lib/clock/offset";

/**
 * `pnpm check:clock`: a development machine whose clock drifts makes every authenticator code
 * fail (Supabase Auth runs in Docker on the host clock; phones use network time), while the
 * automated tests still pass because they compute codes from the same drifted clock. Found in
 * Phase 4 manual testing: the Windows clock was 95 s ahead and never synchronized.
 */
describe("clock drift check", () => {
  it("reads HTTP Date headers", () => {
    expect(parseHttpDate("Wed, 09 Dec 2026 12:01:05 GMT")).toBe(
      Date.UTC(2026, 11, 9, 12, 1, 5) / 1000,
    );
    expect(parseHttpDate(null)).toBeNull();
    expect(parseHttpDate("not a date")).toBeNull();
  });

  it("measures the offset against the middle of the request", () => {
    const remote = Date.UTC(2026, 11, 9, 12, 1, 5) / 1000;
    // Local clock read 12:02:40.0 when sending and 12:02:41.0 on receipt: 95.5 s ahead.
    const sent = Date.UTC(2026, 11, 9, 12, 2, 40);
    expect(offsetSeconds(sent, sent + 1000, remote)).toBe(96);
    expect(offsetSeconds(sent - 95_500, sent - 94_500, remote)).toBe(0);
  });

  it("takes the median of several references, so one wrong server does not decide", () => {
    expect(median([95, 96, 3600])).toBe(96);
    expect(median([1, 3])).toBe(2);
    expect(median([])).toBeNull();
  });

  it("flags the drift found in manual testing and explains the fix", () => {
    const result = assessClock("This computer", [95, 96, 100]);
    expect(result.status).toBe("drift");
    if (result.status !== "drift") return;
    expect(result.driftSeconds).toBe(96);
    expect(result.message).toMatch(/96 s ahead of internet time/);
    expect(result.message).toMatch(/±30 s/);
    expect(result.message).toMatch(/Sync now/);
    // The second manual-testing incident: a manual time change left the clock 56 s behind.
    const behind = assessClock("Local Supabase", [-56, -55, -56]);
    expect(behind).toMatchObject({ status: "drift", driftSeconds: -56 });
    expect(behind.message).toMatch(/56 s behind internet time\./);
  });

  it("accepts small drift and reports unreachable references as unknown", () => {
    expect(CLOCK_DRIFT_LIMIT_SECONDS).toBeLessThan(30);
    expect(assessClock("This computer", [2, -1, 0])).toMatchObject({
      status: "ok",
      driftSeconds: 0,
    });
    expect(assessClock("This computer", [10]).status).toBe("ok");
    expect(assessClock("This computer", [11]).status).toBe("drift");
    expect(assessClock("This computer", []).status).toBe("unknown");
  });
});
