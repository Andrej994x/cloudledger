import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { config as proxyConfig } from "@/proxy";

/**
 * F-263 / F-264 boundary tests. Next.js 16.4.6 (and every release up to the 16.6 canary
 * checked on 2026-12-07) bundles ws 8.2.3 and picomatch 4.0.1, both in advisory-affected
 * ranges, with no vendor fix available. These tests keep the application outside the
 * affected paths and force a re-check when Next is upgraded.
 */

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  engines: { node: string };
  dependencies: Record<string, string>;
};

describe("bundled ws (F-263)", () => {
  it("the supported runtime has a native WebSocket, so Next never installs its bundled ws polyfill", () => {
    expect(pkg.engines.node).toBe(">=22.0.0");
    expect(Number(process.versions.node.split(".")[0])).toBeGreaterThanOrEqual(22);
    expect(typeof globalThis.WebSocket).toBe("function");
  });
});

describe("bundled picomatch (F-264)", () => {
  // Constructs behind GHSA-c2c7-rcm5-vvqj (extglob quantifiers) and GHSA-3v7f-55p6-f55p
  // (POSIX classes) — patterns must stay static configuration without them.
  const UNSAFE = /[+*?@!]\(|\[\[:/;

  it("no image patterns are configured", () => {
    expect(nextConfig.images?.remotePatterns ?? []).toEqual([]);
    expect(nextConfig.images?.localPatterns ?? []).toEqual([]);
  });

  it("proxy matchers are static and use no affected glob constructs", () => {
    for (const m of proxyConfig.matcher) {
      expect(typeof m).toBe("string");
      expect(m).not.toMatch(UNSAFE);
    }
  });
});

describe("re-verification tripwire", () => {
  it("Next is the version whose bundled dependencies were reviewed", () => {
    // When this fails after a Next upgrade: re-check the bundled ws and picomatch versions in
    // packages/next/package.json of the new release, update docs/SECURITY.md (Dependencies)
    // and the remediation tracker (F-263, F-264), then update this pin.
    expect(pkg.dependencies.next).toBe("16.4.6");
  });
});
