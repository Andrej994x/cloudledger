import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Documentation must not promise what nothing has verified (F-375, G-06). These guard the
 * corrected wording; they do not assert prices or provider terms.
 */

const FILES: string[] = [
  ...readdirSync("docs")
    .filter((f) => f.endsWith(".md") && f !== "PRODUCT_SPECIFICATION.md")
    .map((f) => `docs/${f}`),
  "README.md",
];
const DOCS = FILES.map((f) => [f, readFileSync(f, "utf8")] as const);

describe("documentation claims", () => {
  it("does not promise a zero hosting cost per demo visitor (F-375)", () => {
    for (const [file, text] of DOCS) {
      expect(text, file).not.toMatch(/no per-visitor cost/i);
      expect(text, file).not.toMatch(/zero cost per visitor/i);
      expect(text, file).not.toMatch(/Cost per visitor\s*\|\s*None/i);
    }
    expect(readFileSync("docs/DEPLOYMENT_READINESS.md", "utf8")).toMatch(
      /counts against the hosting plan/,
    );
  });
});

/** GitHub's heading anchors: lower-case, punctuation removed, spaces to hyphens. */
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const line of markdown.replace(/^```[\s\S]*?^```/gm, "").split("\n")) {
    const m = /^#{1,6}\s+(.*)$/.exec(line);
    if (!m) continue;
    const base = m[1]!
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

/** Markdown without fenced code blocks and inline code, where `](…)` is not a link. */
function stripCode(markdown: string): string {
  return markdown.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
}

describe("documentation links (G-06)", () => {
  it("every relative link and anchor in the documentation resolves", () => {
    const broken: string[] = [];
    for (const [file, text] of DOCS) {
      for (const [, target] of stripCode(text).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:)/.test(target!)) continue;
        const [rel, hash] = target!.split("#") as [string, string | undefined];
        const resolved = rel ? path.join(path.dirname(file), decodeURIComponent(rel)) : file;
        if (!existsSync(resolved)) {
          broken.push(`${file} → ${target}`);
          continue;
        }
        if (hash && resolved.endsWith(".md") && !anchors(readFileSync(resolved, "utf8")).has(hash))
          broken.push(`${file} → ${target} (no such heading)`);
      }
    }
    expect(broken).toEqual([]);
  });
});

describe("requirements traceability (G-06)", () => {
  /** Requirements verified by CI tooling (lint, build, type diff, secret scan) name this file. */
  const CI_WORKFLOW = ".github/workflows/ci.yml";
  const text = readFileSync("docs/REQUIREMENTS_TRACEABILITY.md", "utf8");
  const ABBREVIATIONS: Record<string, string> = {
    rls: "tests/integration/rls.test.ts",
    "perm-int": "tests/integration/permissions.test.ts",
    "demo-ws": "tests/integration/demo-workspace.test.ts",
    sync: "tests/integration/sync-engine.test.ts",
    conn: "tests/integration/connections.test.ts",
    admin: "tests/integration/live-admin.test.ts",
    pgtap: "supabase/tests/database/001_security_invariants.test.sql",
    "e2e-demo": "tests/e2e/demo.spec.ts",
    "e2e-auth": "tests/e2e/auth.spec.ts",
    "e2e-landing": "tests/e2e/landing.spec.ts",
    ui: "tests/unit/components",
  };
  const rows = text
    .split("\n")
    .filter((l) => /^\| R\d/.test(l))
    .map((l) => l.split("|").map((c) => c.trim()));

  it("marks a requirement verified only when it names a test that exists", () => {
    const unsupported: string[] = [];
    for (const cells of rows) {
      const [, id, , , tests = "", status = ""] = cells;
      if (!status.startsWith("Verified")) continue;
      const named = [...tests.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
      const exists = named.some((n) => {
        const file = ABBREVIATIONS[n] ?? n.split(" ")[0]!.replace(/[*{].*$/, "");
        const evidence = /^(tests|supabase\/tests)\//.test(file) || file === CI_WORKFLOW;
        return evidence && existsSync(file);
      });
      if (!exists) unsupported.push(id!);
    }
    expect(unsupported).toEqual([]);
  });

  it("names the findings behind every requirement the audit found defective", () => {
    // The independent audit (docs/audit/02_REQUIREMENTS_AUDIT.md) found these requirements
    // defective. Their rows must cite the findings and say whether the fixes await independent
    // verification or are still open, instead of presenting them as plainly verified.
    const audited: Record<string, string[]> = {
      "R8.3": ["F-20"],
      "R9.3": ["F-10"],
      "R9.7": ["F-09"],
      "R9.8": ["F-10"],
      "R10.1": ["F-07"],
      "R13.1": ["F-02", "F-12"],
      R14: ["F-03", "F-13"],
      R16: ["F-07", "F-12", "F-17"],
      R20: ["F-01", "F-02", "F-03", "F-06", "F-13"],
      R21: ["F-04", "F-05", "F-07", "F-11", "F-19"],
      R22: ["F-14", "F-15"],
      R23: ["F-12"],
      R24: ["F-06", "F-07"],
      R28: ["F-09"],
      "R33.3": ["F-09"],
      "R34.3": ["F-16"],
      R36: ["F-09", "F-10"],
    };
    for (const [id, findings] of Object.entries(audited)) {
      const status = rows.find((c) => c[1] === id)?.[5] ?? "";
      for (const f of findings) expect(status, `${id} ${f}`).toContain(f);
      expect(status, id).toMatch(/awaiting independent verification|open/);
    }
  });
});

describe("test-depth catalogue (G-07)", () => {
  it("every finding cited as covered in TESTING.md is named by a test", () => {
    const testing = readFileSync("docs/TESTING.md", "utf8");
    const section = testing.slice(
      testing.indexOf("| Category"),
      testing.indexOf("## What is not automated"),
    );
    const tests = [
      ...["tests/unit", "tests/integration", "tests/e2e"].flatMap((d) =>
        readdirSync(d, { recursive: true, encoding: "utf8" })
          .filter((f) => /\.(test|spec)\.tsx?$/.test(f))
          .map((f) => readFileSync(path.join(d, f), "utf8")),
      ),
      ...readdirSync("supabase/tests/database").map((f) =>
        readFileSync(path.join("supabase/tests/database", f), "utf8"),
      ),
    ].join("\n");
    const cited = [...new Set(section.match(/\b[FGON]-\d+\b/g) ?? [])];
    expect(cited.length).toBeGreaterThan(30);
    const named = (id: string) => new RegExp(String.raw`\b${id}\b`).test(tests);
    expect(cited.filter((id) => !named(id))).toEqual([]);
  });
});
