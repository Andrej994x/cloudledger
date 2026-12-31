import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NOTIFICATION_PERMISSION } from "@/lib/domain/notification-access";
import { DEFERRED_NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORIES } from "@/lib/domain/types";

/**
 * F-04 (OD-30-7): only categories CloudLedger produces are offered as preferences. Producers are
 * the synchronization's `notify` (src/lib/sync/engine.ts) and, for credentials (GR-06), the
 * database functions of the Microsoft Graph migrations.
 */
describe("notification categories (F-04)", () => {
  const engine = readFileSync("src/lib/sync/engine.ts", "utf8");
  const access = readFileSync(
    "supabase/migrations/20261231000100_identity_information_access.sql",
    "utf8",
  );
  const database = readFileSync(
    "supabase/migrations/20261231000300_directory_queries_notices.sql",
    "utf8",
  );
  const produced = new Set(
    [
      ...engine.matchAll(
        /notify\([^)]*?"(budget_threshold|security_finding|resource_health|sync_failed|credential_expiring|infrastructure_change|recommendation|cost_anomaly|monitor_alert|app_credential_expiry)"/gs,
      ),
      ...database.matchAll(/private\.notify\(\w+\.organization_id, \w+\.client_id, '(\w+)'/g),
    ].map((m) => m[1]),
  );

  it("offers exactly the categories that are produced", () => {
    expect([...produced].sort()).toEqual([...NOTIFICATION_CATEGORIES].sort());
  });

  it("knows the permission the database reads each category under (L-07)", () => {
    const sql = /function private\.notification_permission[\s\S]*?end;/.exec(access)![0];
    const inDatabase = [...sql.matchAll(/when '(\w+)' then '([\w.]+)'/g)].map((m) => [m[1], m[2]]);
    expect(Object.fromEntries(inDatabase)).toEqual(NOTIFICATION_PERMISSION);
  });

  it("defers the category without a producer and keeps it out of the preferences", () => {
    expect(DEFERRED_NOTIFICATION_CATEGORIES).toEqual(["recommendation"]);
    for (const c of DEFERRED_NOTIFICATION_CATEGORIES) {
      expect(NOTIFICATION_CATEGORIES).not.toContain(c);
      expect(produced.has(c)).toBe(false);
    }
  });
});
