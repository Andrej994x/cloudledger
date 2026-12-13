import { API_VERSIONS, RG_QUERIES, type AzureReader } from "@/lib/cloud/providers/azure/client";
import {
  AzureApiError,
  IncompleteResultError,
  incompleteText,
} from "@/lib/cloud/providers/azure/transport";
import type { EvidenceOutcome } from "@/lib/cloud/contract";
import type { Resource } from "@/lib/domain/types";

export type { EvidenceOutcome };

/**
 * Security evidence Resource Graph does not return (F-15), collected read-only before the
 * security rules run and attached to `resource.properties._cloudledger`:
 *
 * | Key                  | Resource types            | Source (GET unless noted)                              |
 * | -------------------- | ------------------------- | ------------------------------------------------------ |
 * | `sqlFirewall`        | SQL servers               | `…/firewallRules` (all pages; child `properties`)      |
 * | `sqlAuditing`        | SQL servers               | `…/auditingSettings/default`                           |
 * | `webConfig`          | App Service sites         | `…/config/web`                                         |
 * | `diagnosticSettings` | Key vaults, NSGs          | `…/providers/Microsoft.Insights/diagnosticSettings`    |
 * | `backup`             | Virtual machines          | Resource Graph `recoveryservicesresources` (POST query) |
 *
 * A read that fails leaves the key absent and records why in `_cloudledger.unavailable`, so
 * the rule reports unknown with the reason — never a pass or a fail. Reads are bounded per
 * run; resources beyond the bound are reported as not collected.
 */

export const MAX_EVIDENCE_READS = 600;
const CONCURRENCY = 4;

type Key = "sqlFirewall" | "sqlAuditing" | "webConfig" | "diagnosticSettings" | "backup";

const LABEL: Record<Key, string> = {
  sqlFirewall: "SQL firewall rules",
  sqlAuditing: "SQL server auditing settings",
  webConfig: "App Service configuration",
  diagnosticSettings: "Diagnostic settings",
  backup: "Azure Backup items",
};

interface Task {
  index: number;
  key: Key;
  read: () => Promise<unknown>;
}

/** Why a read failed, without provider text (F-240). */
function reasonOf(e: unknown): string {
  if (e instanceof AzureApiError) return `HTTP ${e.status}${e.code ? ` ${e.code}` : ""}`;
  if (e instanceof IncompleteResultError) return incompleteText(e.reason);
  throw e;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v != null && typeof v === "object" && !Array.isArray(v);

/** `{ value?: … }` style child `properties`, or null. */
const propsOf = (v: unknown): Record<string, unknown> | null =>
  isObject(v) && isObject(v.properties) ? v.properties : null;

function firewall(items: unknown[]) {
  return {
    rules: items.map((item) => {
      const props = propsOf(item);
      return {
        name: isObject(item) && typeof item.name === "string" ? item.name : null,
        // Official child shape: addresses live under `properties` (F-15 addendum).
        startIpAddress: props?.startIpAddress ?? null,
        endIpAddress: props?.endIpAddress ?? null,
      };
    }),
  };
}

function auditing(body: unknown) {
  return { state: propsOf(body)?.state ?? null };
}

function webConfig(body: unknown) {
  const props = propsOf(body);
  return {
    minTlsVersion: props?.minTlsVersion ?? null,
    scmMinTlsVersion: props?.scmMinTlsVersion ?? null,
    ftpsState: props?.ftpsState ?? null,
  };
}

function diagnostics(items: unknown[]) {
  return items.map((item) => {
    const props = propsOf(item);
    const logs = props?.logs;
    return {
      name: isObject(item) && typeof item.name === "string" ? item.name : null,
      // A destination resource ID proves where the logs go. Its absence is not read as "no
      // destination": Microsoft does not document an empty setting, so an incomplete document
      // stays unknown (CX-VREM-R-02).
      destination:
        props &&
        [
          "workspaceId",
          "storageAccountId",
          "eventHubAuthorizationRuleId",
          "marketplacePartnerId",
        ].some((k) => typeof props[k] === "string" && props[k] !== "")
          ? true
          : null,
      // Only a returned array lists the configured log categories (possibly none); a missing
      // or malformed `logs` is unknown, never "no logs" (CX-VREM-R-02).
      logs:
        logs === undefined || logs === null
          ? null
          : Array.isArray(logs)
            ? logs.map((l) => ({
                category: isObject(l) && typeof l.category === "string" ? l.category : null,
                categoryGroup:
                  isObject(l) && typeof l.categoryGroup === "string" ? l.categoryGroup : null,
                // Only a boolean is evidence; anything else stays null, never false (CX-VREM4-03).
                enabled: isObject(l) && typeof l.enabled === "boolean" ? l.enabled : null,
              }))
            : null,
    };
  });
}

export async function collectSecurityEvidence(
  resources: readonly Resource[],
  reader: AzureReader,
  subscriptionIds: readonly string[],
  opts: { check?: () => void; max?: number } = {},
): Promise<EvidenceOutcome> {
  const max = opts.max ?? MAX_EVIDENCE_READS;
  const out = resources.map((r) => ({ ...r, properties: { ...r.properties } }));
  const collected = new Map<number, Record<string, unknown>>();
  const unavailable = new Map<number, Record<string, string>>();
  const failures = new Map<Key, { failed: number; total: number; reasons: Set<string> }>();
  const set = (index: number, key: Key, value: unknown) =>
    collected.set(index, { ...collected.get(index), [key]: value });
  const fail = (index: number, key: Key, reason: string) => {
    unavailable.set(index, {
      ...unavailable.get(index),
      [key]: `${LABEL[key]} could not be read (${reason}).`,
    });
    const f = failures.get(key) ?? { failed: 0, total: 0, reasons: new Set<string>() };
    f.failed++;
    f.reasons.add(reason);
    failures.set(key, f);
  };
  const count = (key: Key) => {
    const f = failures.get(key) ?? { failed: 0, total: 0, reasons: new Set<string>() };
    f.total++;
    failures.set(key, f);
  };

  const tasks: Task[] = [];
  out.forEach((r, index) => {
    if (r.deletedAt || r.provider !== "azure") return;
    const id = r.externalId;
    switch (r.providerType.toLowerCase()) {
      case "microsoft.sql/servers":
        tasks.push({
          index,
          key: "sqlFirewall",
          read: async () => firewall(await reader.armList(`${id}/firewallRules`, API_VERSIONS.sql)),
        });
        tasks.push({
          index,
          key: "sqlAuditing",
          read: async () =>
            auditing(await reader.armGet(`${id}/auditingSettings/default`, API_VERSIONS.sql)),
        });
        break;
      case "microsoft.web/sites":
        tasks.push({
          index,
          key: "webConfig",
          read: async () => webConfig(await reader.armGet(`${id}/config/web`, API_VERSIONS.web)),
        });
        break;
      case "microsoft.keyvault/vaults":
      case "microsoft.network/networksecuritygroups":
        tasks.push({
          index,
          key: "diagnosticSettings",
          read: async () =>
            diagnostics(
              await reader.armList(
                `${id}/providers/Microsoft.Insights/diagnosticSettings`,
                API_VERSIONS.diagnosticSettings,
              ),
            ),
        });
        break;
    }
  });

  let reads = 0;
  const run = tasks.slice(0, max);
  for (const t of tasks.slice(max)) {
    count(t.key);
    fail(t.index, t.key, `not read this run: more than ${max} configuration reads`);
  }
  for (let i = 0; i < run.length; i += CONCURRENCY) {
    opts.check?.();
    await Promise.all(
      run.slice(i, i + CONCURRENCY).map(async (t) => {
        count(t.key);
        reads++;
        try {
          set(t.index, t.key, await t.read());
        } catch (e) {
          fail(t.index, t.key, reasonOf(e));
        }
      }),
    );
  }

  // Azure VM backup protection: one Resource Graph query across the connection's
  // subscriptions (a vault may be in another subscription of the tenant).
  const vms = out
    .map((r, index) => ({ r, index }))
    .filter(
      ({ r }) =>
        !r.deletedAt && r.providerType.toLowerCase() === "microsoft.compute/virtualmachines",
    );
  if (vms.length > 0) {
    opts.check?.();
    reads++;
    let byVm: Map<string, string[]> | null = null;
    let reason: string | null = null;
    try {
      const res = await reader.resourceGraph<{ sourceResourceId?: unknown; state?: unknown }>(
        RG_QUERIES.backupItems,
        subscriptionIds,
      );
      if (!res.complete) reason = res.reason ? incompleteText(res.reason) : "incomplete";
      else {
        byVm = new Map();
        for (const row of res.rows) {
          if (typeof row.sourceResourceId !== "string") continue;
          const list = byVm.get(row.sourceResourceId.toLowerCase()) ?? [];
          list.push(typeof row.state === "string" ? row.state : "");
          byVm.set(row.sourceResourceId.toLowerCase(), list);
        }
      }
    } catch (e) {
      reason = reasonOf(e);
    }
    for (const { r, index } of vms) {
      count("backup");
      if (byVm)
        set(index, "backup", {
          subscriptions: subscriptionIds.length,
          items: (byVm.get(r.externalId.toLowerCase()) ?? []).map((state) => ({ state })),
        });
      else fail(index, "backup", reason ?? "incomplete");
    }
  }

  for (const [index, values] of collected)
    out[index]!.properties._cloudledger = {
      ...(out[index]!.properties._cloudledger as Record<string, unknown> | undefined),
      ...values,
    };
  for (const [index, values] of unavailable) {
    const cl = (out[index]!.properties._cloudledger ?? {}) as Record<string, unknown>;
    out[index]!.properties._cloudledger = {
      ...cl,
      unavailable: { ...(cl.unavailable as Record<string, string> | undefined), ...values },
    };
  }

  const notes = [...failures.entries()]
    .filter(([, f]) => f.failed > 0)
    .map(
      ([key, f]) =>
        `${LABEL[key]} could not be read for ${f.failed} of ${f.total} resource(s) (${[...f.reasons].slice(0, 3).join("; ")}); the affected checks are unknown`,
    );
  return { resources: out, reads, notes };
}
