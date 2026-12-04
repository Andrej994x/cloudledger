import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/safe-next";

describe("safeNext", () => {
  it("keeps same-site relative paths", () => {
    expect(safeNext("/app/costs?range=30d")).toBe("/app/costs?range=30d");
    expect(safeNext("/invite/abc")).toBe("/invite/abc");
  });

  it.each([
    null,
    "",
    "https://evil.example",
    "//evil.example/path",
    "/\\evil.example",
    "javascript:alert(1)",
    "/app\n/x",
  ])("rejects %j", (value) => {
    expect(safeNext(value)).toBe("/app");
  });
});
