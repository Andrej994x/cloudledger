import { describe, expect, it } from "vitest";
import { extensionsText } from "@/features/security/defender-plans";

/** A state that Microsoft did not report, or that is not known here, is never counted as "off". */
describe("extensions of a Defender plan", () => {
  it.each([
    [["True", "False"], "1 of 2 enabled"],
    [["True", null, "False"], "1 of 3 enabled, 1 unknown"],
    [[null], "1, state unknown"],
    [["False"], "0 of 1 enabled"],
    [["Unknown", "true"], "1 of 2 enabled, 1 unknown"],
    [[true, false, null], "1 of 3 enabled, 1 unknown"],
  ])("%j: %s", (states, text) => {
    expect(extensionsText(states.map((isEnabled) => ({ isEnabled })))).toBe(text);
  });
});
