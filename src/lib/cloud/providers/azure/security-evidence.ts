import { API_VERSIONS, RG_QUERIES, type AzureReader } from "@/lib/cloud/providers/azure/client";
import { ProviderReadError } from "@/lib/cloud/contract";
import {
  AzureApiError,
  AzureThrottledError,
  IncompleteResultError,
  incompleteText,
  type RequestBudget,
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
 * | `network`            | Virtual machines          | The VM, then each NIC it lists (ARM, CX-R2-01)          |
 *
 * A read that fails leaves the key absent and records why in `_cloudledger.unavailable`, so
 * the rule reports unknown with the reason — never a pass or a fail.
 *
 * Request budget (CX-R3-01): the stage sends at most MAX_EVIDENCE_READS HTTP requests per run,
 * of which at most MAX_NETWORK_READS are VM and NIC reads. Every request counts — retries after
 * throttling or a temporary error, list pages and the backup query included — and is charged
 * by the transport immediately before it is sent. A read the budget refuses fails like any
 * other: its check is unknown with the reason.
 *
 * Provider delays (CX-R4-01): a temporary failure is reported as such (`transient`), with the
 * longest delay Azure asked for, so the sync records the wait and plans a follow-up after it.
 * Once Azure asks for a delay longer than a run waits in place, no further request is sent in
 * this run; the reads not made are unknown with that reason.
 *
 * `network` (CX-R2-01): Resource Graph "isn't strongly consistent" and omits what the caller
 * may not read, so a VM's public IP check passes only on its current Azure Resource Manager
 * documents: the VM (for its list of network interfaces) and each NIC it lists. They are read
 * separately, not as one atomic snapshot; the time of the reads is recorded.
 */

/** HTTP requests of the evidence stage per run (CX-R3-01). */
export const MAX_EVIDENCE_READS = 600;
/** HTTP requests for VM and NIC documents (`network`) per run, within MAX_EVIDENCE_READS (CBD-24). */
export const MAX_NETWORK_READS = 200;
const CONCURRENCY = 4;

type Key =
  "sqlFirewall" | "sqlAuditing" | "webConfig" | "diagnosticSettings" | "backup" | "network";

const LABEL: Record<Key, string> = {
  sqlFirewall: "SQL firewall rules",
  sqlAuditing: "SQL server auditing settings",
  webConfig: "App Service configuration",
  diagnosticSettings: "Diagnostic settings",
  backup: "Azure Backup items",
  network: "Virtual machine network interfaces (Azure Resource Manager)",
};

/** A request refused because the run's request budget is spent. */
class BudgetSpent extends Error {}

interface Task {
  index: number;
  key: Key;
  read: (budget: RequestBudget) => Promise<unknown>;
}

/** Why a read failed, without provider text (F-240). */
function reasonOf(e: unknown): string {
  if (e instanceof BudgetSpent) return e.message;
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

/**
 * The parts of a NIC's IP configurations the VM public IP check reads, as Azure returned them:
 * `publicIPAddress` reduced to its reference (or kept as returned when it is not one), so an
 * unrecognized value stays unrecognized (CX-VREM-R-02).
 */
function ipConfigurations(nic: unknown): unknown {
  const configs = propsOf(nic)?.ipConfigurations;
  if (!Array.isArray(configs)) return null;
  return configs.map((c) => {
    const props = propsOf(c);
    if (!props) return { id: isObject(c) ? (c.id ?? null) : null, properties: null };
    const pip = props.publicIPAddress;
    return {
      id: isObject(c) ? (c.id ?? null) : null,
      properties: {
        privateIPAllocationMethod: props.privateIPAllocationMethod ?? null,
        ...(pip === undefined
          ? {}
          : { publicIPAddress: isObject(pip) && "id" in pip ? { id: pip.id } : pip }),
      },
    };
  });
}

/**
 * CX-R2-01: the VM's current network interface list and each listed NIC, from Azure Resource
 * Manager. `networkInterfaces` is null when the VM document lists none readably; a NIC that
 * could not be read carries the reason instead of `ipConfigurations`.
 */
async function networkEvidence(
  vmId: string,
  reader: AzureReader,
  budget: RequestBudget,
  why: (e: unknown) => string,
  failed: (reason: string) => void,
) {
  const readAt = new Date().toISOString();
  const vm = await reader.armGet(vmId, API_VERSIONS.compute, { budget });
  const profile = propsOf(vm)?.networkProfile;
  const refs = isObject(profile) ? profile.networkInterfaces : undefined;
  if (!Array.isArray(refs) || refs.length === 0) return { readAt, networkInterfaces: null };
  const ids = refs.map((x) => (isObject(x) && typeof x.id === "string" ? x.id : null));
  const nics: Record<string, unknown> = {};
  let firstFailure: string | null = null;
  for (const id of ids) {
    if (!id || id.toLowerCase() in nics) continue;
    try {
      nics[id.toLowerCase()] = {
        ipConfigurations: ipConfigurations(
          await reader.armGet(id, API_VERSIONS.network, { budget }),
        ),
      };
    } catch (e) {
      const reason = why(e);
      firstFailure ??= reason;
      nics[id.toLowerCase()] = { unavailable: reason };
    }
  }
  if (firstFailure) failed(firstFailure);
  return { readAt, networkInterfaces: ids, nics };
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
          read: async (budget) =>
            firewall(await reader.armList(`${id}/firewallRules`, API_VERSIONS.sql, { budget })),
        });
        tasks.push({
          index,
          key: "sqlAuditing",
          read: async (budget) =>
            auditing(
              await reader.armGet(`${id}/auditingSettings/default`, API_VERSIONS.sql, { budget }),
            ),
        });
        break;
      case "microsoft.web/sites":
        tasks.push({
          index,
          key: "webConfig",
          read: async (budget) =>
            webConfig(await reader.armGet(`${id}/config/web`, API_VERSIONS.web, { budget })),
        });
        break;
      case "microsoft.keyvault/vaults":
      case "microsoft.network/networksecuritygroups":
        tasks.push({
          index,
          key: "diagnosticSettings",
          read: async (budget) =>
            diagnostics(
              await reader.armList(
                `${id}/providers/Microsoft.Insights/diagnosticSettings`,
                API_VERSIONS.diagnosticSettings,
                { budget },
              ),
            ),
        });
        break;
      case "microsoft.compute/virtualmachines":
        tasks.push({
          index,
          key: "network",
          read: (budget) =>
            networkEvidence(id, reader, budget, why, (reason) => fail(index, "network", reason)),
        });
        break;
    }
  });

  // CX-R3-01: every HTTP request of this stage, retries and pages included, is charged before
  // it is sent: to the run's budget, and VM and NIC requests also to their own cap (CBD-24).
  // Charging is synchronous, so concurrent reads cannot exceed either cap. A request the
  // budget refuses fails its read, which leaves the check unknown with the reason. Which reads
  // are refused can depend on timing when Azure asks for retries; the caps cannot.
  let requests = 0;
  let networkRequests = 0;
  // CX-R4-01: temporary failures and the delays Azure asked for, for the stage result.
  const waits: (number | null)[] = [];
  let deferred = false;
  const why = (e: unknown): string => {
    if (e instanceof ProviderReadError && e.transient) waits.push(e.retryAfterMs);
    if (e instanceof AzureThrottledError) deferred = true;
    return reasonOf(e);
  };
  const budgetFor = (key: Key): RequestBudget => ({
    take() {
      if (deferred)
        throw new BudgetSpent(
          "not read this run: Azure asked CloudLedger to wait before reading again",
        );
      if (requests >= max)
        throw new BudgetSpent(`not read this run: more than ${max} configuration requests`);
      if (key === "network" && networkRequests >= MAX_NETWORK_READS)
        throw new BudgetSpent(
          `not read this run: more than ${MAX_NETWORK_READS} network interface requests`,
        );
      requests++;
      if (key === "network") networkRequests++;
    },
  });

  // Azure VM backup protection: one Resource Graph query across the connection's
  // subscriptions (a vault may be in another subscription of the tenant). Read first, so the
  // per-resource reads cannot spend the budget it needs.
  const vms = out
    .map((r, index) => ({ r, index }))
    .filter(
      ({ r }) =>
        !r.deletedAt && r.providerType.toLowerCase() === "microsoft.compute/virtualmachines",
    );
  if (vms.length > 0) {
    opts.check?.();
    let byVm: Map<string, string[]> | null = null;
    let reason: string | null = null;
    try {
      const res = await reader.resourceGraph<{ sourceResourceId?: unknown; state?: unknown }>(
        RG_QUERIES.backupItems,
        subscriptionIds,
        undefined,
        undefined,
        { budget: budgetFor("backup") },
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
      reason = why(e);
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

  for (let i = 0; i < tasks.length; i += CONCURRENCY) {
    opts.check?.();
    await Promise.all(
      tasks.slice(i, i + CONCURRENCY).map(async (t) => {
        count(t.key);
        try {
          set(t.index, t.key, await t.read(budgetFor(t.key)));
        } catch (e) {
          fail(t.index, t.key, why(e));
        }
      }),
    );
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
  const delays = waits.filter((w): w is number => w !== null);
  return {
    resources: out,
    reads: requests,
    notes,
    ...(waits.length
      ? { transient: { retryAfterMs: delays.length ? Math.max(...delays) : null } }
      : {}),
  };
}
