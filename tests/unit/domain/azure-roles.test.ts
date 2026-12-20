import { describe, expect, it } from "vitest";
import { AZURE_ROLES, nonReadDisclosure } from "@/lib/domain/azure-roles";

/**
 * F-25: role guidance never suggests a role with non-read actions without saying so, and the
 * missing-metrics advice points at the read permission that is actually needed. Role actions
 * are pinned to the Microsoft Learn built-in role definitions (verified 2026-12-07); a change
 * here must be re-verified against those pages.
 */

describe("documented Azure role facts (F-25)", () => {
  it("Reader is read-only; the other roles disclose their non-read actions", () => {
    expect(AZURE_ROLES.reader.nonReadActions).toEqual([]);
    expect(nonReadDisclosure(AZURE_ROLES.reader)).toBe("");
    expect(AZURE_ROLES.costManagementReader.nonReadActions).toEqual(["Microsoft.Support/*"]);
    expect(AZURE_ROLES.monitoringReader.nonReadActions).toEqual([
      "Microsoft.OperationalInsights/workspaces/search/action",
      "Microsoft.Support/*",
    ]);
    expect(AZURE_ROLES.securityReader.nonReadActions).toHaveLength(5);
    for (const a of AZURE_ROLES.securityReader.nonReadActions) expect(a).toMatch(/\/action$/);
    expect(nonReadDisclosure(AZURE_ROLES.monitoringReader)).toMatch(
      /Monitoring Reader also grants .*Microsoft\.Support\/\* \(.*support tickets\)/,
    );
  });

  it("every role cites its Microsoft Learn definition", () => {
    for (const r of Object.values(AZURE_ROLES)) {
      expect(r.source).toMatch(
        /^https:\/\/learn\.microsoft\.com\/en-us\/azure\/role-based-access-control\/built-in-roles\//,
      );
      expect(r.roleId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
