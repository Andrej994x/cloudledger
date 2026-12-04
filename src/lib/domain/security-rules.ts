import { portalUrl } from "./resource-types";
import type { Finding, FindingStatus, Relationship, Resource, Severity } from "./types";

/**
 * CloudLedger deterministic security rule engine (read-only).
 *
 * Each rule inspects the normalized, secret-free configuration that synchronization stores
 * in `resource.properties` and returns one of: pass, fail, not_applicable, unknown.
 * `unknown` means the evidence needed was not available (e.g. missing permission or a
 * property the provider did not return) — it never produces or resolves a finding.
 *
 * Severities are contextual. A public endpoint is not automatically a vulnerability; rules
 * explain the risk and the conditions under which the configuration may be intentional.
 */

export type CheckResult = "pass" | "fail" | "not_applicable" | "unknown";

export interface RuleContext {
  relationships: readonly Relationship[];
  resourcesById: ReadonlyMap<string, Resource>;
}

export interface RuleOutcome {
  result: CheckResult;
  evidence?: Record<string, unknown>;
}

export interface SecurityRule {
  id: string;
  title: string;
  severity: Severity;
  appliesTo: readonly string[];
  description: string;
  risk: string;
  remediation: string;
  evaluate: (resource: Resource, ctx: RuleContext) => RuleOutcome;
}

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    const rec = cur as Record<string, unknown>;
    const key = Object.keys(rec).find((k) => k.toLowerCase() === part.toLowerCase());
    if (key === undefined) return undefined;
    cur = rec[key];
  }
  return cur;
}

const p = (r: Resource, path: string) => getPath(r.properties, path);
const unknown = (missing: string): RuleOutcome => ({ result: "unknown", evidence: { missing } });
const OLD_TLS = new Set(["tls1_0", "tls1_1", "1.0", "1.1", "tls10", "tls11"]);
const isOldTls = (v: unknown) =>
  typeof v === "string" && OLD_TLS.has(v.toLowerCase().replace(/\s/g, ""));
const MGMT_PORTS: Record<string, string> = {
  "22": "SSH",
  "3389": "RDP",
  "5985": "WinRM",
  "5986": "WinRM",
};
const ANY_SOURCES = new Set(["*", "internet", "0.0.0.0/0", "any", "::/0"]);

function portIncludes(range: string, port: number): boolean {
  if (range === "*") return true;
  const [a, b] = range.split("-").map((x) => Number.parseInt(x, 10));
  if (a === undefined || Number.isNaN(a)) return false;
  return b === undefined || Number.isNaN(b) ? a === port : port >= a && port <= b;
}

export const SECURITY_RULES: readonly SecurityRule[] = [
  {
    id: "storage.public_blob_access",
    title: "Storage account allows anonymous blob access",
    severity: "high",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description:
      "The storage account permits containers to be configured for anonymous (public) read access.",
    risk: "Any container set to public access exposes its blobs to anyone on the internet without authentication. Data leaks through misconfigured containers are a common cause of breaches.",
    remediation:
      "Disable 'Allow Blob anonymous access' on the storage account (Configuration blade) unless public static content is an explicit requirement; serve public content through a CDN instead.",
    evaluate: (r) => {
      const v = p(r, "allowBlobPublicAccess");
      if (v === undefined) return unknown("allowBlobPublicAccess");
      return v === true
        ? { result: "fail", evidence: { allowBlobPublicAccess: true } }
        : { result: "pass" };
    },
  },
  {
    id: "storage.https_only",
    title: "Storage account accepts insecure HTTP traffic",
    severity: "medium",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description: "Secure transfer (HTTPS only) is disabled.",
    risk: "Requests and shared access signatures can be sent in clear text and intercepted.",
    remediation: "Enable 'Secure transfer required' on the storage account.",
    evaluate: (r) => {
      const v = p(r, "supportsHttpsTrafficOnly");
      if (v === undefined) return unknown("supportsHttpsTrafficOnly");
      return v === false
        ? { result: "fail", evidence: { supportsHttpsTrafficOnly: false } }
        : { result: "pass" };
    },
  },
  {
    id: "storage.min_tls",
    title: "Storage account allows outdated TLS versions",
    severity: "medium",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description: "The minimum TLS version is below TLS 1.2.",
    risk: "TLS 1.0 and 1.1 have known weaknesses and are deprecated by Microsoft and most compliance frameworks.",
    remediation: "Set 'Minimum TLS version' to TLS 1.2 after confirming that clients support it.",
    evaluate: (r) => {
      const v = p(r, "minimumTlsVersion");
      if (v === undefined) return unknown("minimumTlsVersion");
      return isOldTls(v)
        ? { result: "fail", evidence: { minimumTlsVersion: v } }
        : { result: "pass", evidence: { minimumTlsVersion: v } };
    },
  },
  {
    id: "storage.network_open",
    title: "Storage account is reachable from all networks",
    severity: "low",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description:
      "Public network access is enabled and the network rule set allows all networks by default.",
    risk: "Authentication still applies, but the data endpoint is exposed to the internet; leaked keys or SAS tokens can be used from anywhere.",
    remediation:
      "Restrict access to selected virtual networks and IP ranges, or use private endpoints. This may be intentional for public workloads.",
    evaluate: (r) => {
      const access = p(r, "publicNetworkAccess");
      const def = p(r, "networkAcls.defaultAction");
      if (def === undefined) return unknown("networkAcls.defaultAction");
      if (typeof access === "string" && access.toLowerCase() === "disabled")
        return { result: "pass", evidence: { publicNetworkAccess: access } };
      return String(def).toLowerCase() === "allow"
        ? {
            result: "fail",
            evidence: { publicNetworkAccess: access ?? "Enabled", defaultAction: def },
          }
        : { result: "pass", evidence: { defaultAction: def } };
    },
  },
  {
    id: "sql.firewall_open_to_internet",
    title: "SQL server firewall allows the entire internet",
    severity: "critical",
    appliesTo: ["microsoft.sql/servers"],
    description: "A server-level firewall rule allows connections from 0.0.0.0 to 255.255.255.255.",
    risk: "The database endpoint is reachable from any IP address and is exposed to credential stuffing and brute-force attacks.",
    remediation:
      "Remove the broad rule and allow only required client IP ranges, or disable public network access and use a private endpoint.",
    evaluate: (r) => {
      const rules = p(r, "firewallRules");
      if (!Array.isArray(rules)) return unknown("firewallRules");
      const open = rules.filter(
        (fr) =>
          getPath(fr, "startIpAddress") === "0.0.0.0" &&
          getPath(fr, "endIpAddress") === "255.255.255.255",
      );
      return open.length
        ? { result: "fail", evidence: { rules: open.map((fr) => getPath(fr, "name")) } }
        : { result: "pass", evidence: { ruleCount: rules.length } };
    },
  },
  {
    id: "sql.allow_azure_services",
    title: "SQL server allows access from all Azure services",
    severity: "medium",
    appliesTo: ["microsoft.sql/servers"],
    description:
      "The 'Allow Azure services and resources to access this server' rule (0.0.0.0–0.0.0.0) is enabled.",
    risk: "Any Azure resource — including resources in other customers' subscriptions — can reach the server endpoint. Authentication still applies.",
    remediation:
      "Disable the rule and use virtual network rules or private endpoints for the specific services that need access.",
    evaluate: (r) => {
      const rules = p(r, "firewallRules");
      if (!Array.isArray(rules)) return unknown("firewallRules");
      const azure = rules.some(
        (fr) =>
          getPath(fr, "startIpAddress") === "0.0.0.0" && getPath(fr, "endIpAddress") === "0.0.0.0",
      );
      return azure
        ? { result: "fail", evidence: { rule: "AllowAllWindowsAzureIps" } }
        : { result: "pass" };
    },
  },
  {
    id: "sql.min_tls",
    title: "SQL server allows outdated TLS versions",
    severity: "medium",
    appliesTo: ["microsoft.sql/servers"],
    description: "The minimal TLS version is below 1.2.",
    risk: "Older TLS versions are deprecated and weaken transport security.",
    remediation: "Set the minimum TLS version to 1.2 on the server's Networking blade.",
    evaluate: (r) => {
      const v = p(r, "minimalTlsVersion");
      if (v === undefined) return unknown("minimalTlsVersion");
      return isOldTls(v) || v === "None"
        ? { result: "fail", evidence: { minimalTlsVersion: v } }
        : { result: "pass", evidence: { minimalTlsVersion: v } };
    },
  },
  {
    id: "app.https_only",
    title: "App Service accepts plain HTTP",
    severity: "high",
    appliesTo: ["microsoft.web/sites"],
    description: "HTTPS Only is disabled, so the app serves content over unencrypted HTTP.",
    risk: "Session cookies and user data can be intercepted or modified in transit.",
    remediation: "Enable 'HTTPS Only' in the app's Configuration > General settings.",
    evaluate: (r) => {
      const v = p(r, "httpsOnly");
      if (v === undefined) return unknown("httpsOnly");
      return v === false ? { result: "fail", evidence: { httpsOnly: false } } : { result: "pass" };
    },
  },
  {
    id: "app.min_tls",
    title: "App Service allows outdated TLS versions",
    severity: "medium",
    appliesTo: ["microsoft.web/sites"],
    description: "The minimum inbound TLS version is below 1.2.",
    risk: "Clients may negotiate deprecated TLS versions.",
    remediation: "Set 'Minimum Inbound TLS Version' to 1.2 or higher.",
    evaluate: (r) => {
      const v = p(r, "siteConfig.minTlsVersion");
      if (v === undefined) return unknown("siteConfig.minTlsVersion");
      return isOldTls(v)
        ? { result: "fail", evidence: { minTlsVersion: v } }
        : { result: "pass", evidence: { minTlsVersion: v } };
    },
  },
  {
    id: "app.ftp_enabled",
    title: "App Service allows unencrypted FTP deployments",
    severity: "medium",
    appliesTo: ["microsoft.web/sites"],
    description: "FTP state is 'AllAllowed', permitting plain FTP in addition to FTPS.",
    risk: "Deployment credentials can be captured in transit.",
    remediation: "Set FTP state to 'FTPS only' or 'Disabled' and prefer CI/CD or zip deployment.",
    evaluate: (r) => {
      const v = p(r, "siteConfig.ftpsState");
      if (v === undefined) return unknown("siteConfig.ftpsState");
      return String(v).toLowerCase() === "allallowed"
        ? { result: "fail", evidence: { ftpsState: v } }
        : { result: "pass", evidence: { ftpsState: v } };
    },
  },
  {
    id: "app.no_managed_identity",
    title: "App Service has no managed identity",
    severity: "informational",
    appliesTo: ["microsoft.web/sites"],
    description: "The app has no system- or user-assigned managed identity.",
    risk: "Not a vulnerability by itself. Apps without a managed identity usually authenticate to other services with stored secrets, which must be rotated and protected.",
    remediation:
      "Enable a managed identity and use it to access Key Vault, storage and databases instead of connection strings with secrets.",
    evaluate: (r) => {
      const v = p(r, "identity.type") ?? p(r, "identityType");
      if (v === undefined) return unknown("identity.type");
      return String(v).toLowerCase() === "none"
        ? { result: "fail", evidence: { identityType: "None" } }
        : { result: "pass", evidence: { identityType: v } };
    },
  },
  {
    id: "keyvault.purge_protection",
    title: "Key Vault purge protection is disabled",
    severity: "medium",
    appliesTo: ["microsoft.keyvault/vaults"],
    description: "Purge protection is not enabled.",
    risk: "Deleted secrets, keys and certificates can be permanently purged during the retention period, by mistake or by an attacker.",
    remediation: "Enable purge protection (it cannot be disabled afterwards).",
    evaluate: (r) => {
      const v = p(r, "enablePurgeProtection");
      if (v === true) return { result: "pass" };
      const soft = p(r, "enableSoftDelete");
      if (v === undefined && soft === undefined) return unknown("enablePurgeProtection");
      return { result: "fail", evidence: { enablePurgeProtection: v ?? false } };
    },
  },
  {
    id: "keyvault.network_open",
    title: "Key Vault is reachable from all networks",
    severity: "medium",
    appliesTo: ["microsoft.keyvault/vaults"],
    description: "Public network access is enabled with a default 'Allow' network rule.",
    risk: "The vault endpoint is exposed to the internet. Access still requires authorization, but network restrictions provide defense in depth for high-value secrets.",
    remediation: "Restrict the firewall to selected networks or use a private endpoint.",
    evaluate: (r) => {
      const access = p(r, "publicNetworkAccess");
      const def = p(r, "networkAcls.defaultAction");
      if (typeof access === "string" && access.toLowerCase() === "disabled")
        return { result: "pass" };
      if (def === undefined) return unknown("networkAcls.defaultAction");
      return String(def).toLowerCase() === "allow"
        ? { result: "fail", evidence: { defaultAction: def } }
        : { result: "pass" };
    },
  },
  {
    id: "nsg.management_ports_open",
    title: "Network security group exposes management ports to the internet",
    severity: "critical",
    appliesTo: ["microsoft.network/networksecuritygroups"],
    description: "An inbound allow rule permits SSH, RDP or WinRM from any source.",
    risk: "Internet-exposed management ports are continuously scanned and brute-forced; RDP exposure in particular is a leading ransomware entry point.",
    remediation:
      "Remove the rule and use Azure Bastion, just-in-time VM access or a VPN; otherwise restrict the source to known IP ranges.",
    evaluate: (r) => {
      const rules = p(r, "securityRules");
      if (!Array.isArray(rules)) return unknown("securityRules");
      const exposed: string[] = [];
      for (const rule of rules) {
        const access = String(
          getPath(rule, "properties.access") ?? getPath(rule, "access") ?? "",
        ).toLowerCase();
        const dir = String(
          getPath(rule, "properties.direction") ?? getPath(rule, "direction") ?? "",
        ).toLowerCase();
        if (access !== "allow" || dir !== "inbound") continue;
        const src = String(
          getPath(rule, "properties.sourceAddressPrefix") ??
            getPath(rule, "sourceAddressPrefix") ??
            "",
        ).toLowerCase();
        if (!ANY_SOURCES.has(src)) continue;
        const ranges = [
          getPath(rule, "properties.destinationPortRange") ?? getPath(rule, "destinationPortRange"),
          ...((getPath(rule, "properties.destinationPortRanges") ??
            getPath(rule, "destinationPortRanges") ??
            []) as unknown[]),
        ].filter((x): x is string => typeof x === "string");
        for (const [port, name] of Object.entries(MGMT_PORTS)) {
          if (ranges.some((rg) => portIncludes(rg, Number(port))))
            exposed.push(`${name} (${port}) via ${String(getPath(rule, "name"))}`);
        }
      }
      return exposed.length ? { result: "fail", evidence: { exposed } } : { result: "pass" };
    },
  },
  {
    id: "vm.public_ip_exposure",
    title: "Virtual machine is directly reachable through a public IP",
    severity: "low",
    appliesTo: ["microsoft.compute/virtualmachines"],
    description: "A public IP address is associated with one of the VM's network interfaces.",
    risk: "Direct exposure increases the attack surface. This can be intentional; review it together with the NSG rules on the NIC and subnet.",
    remediation:
      "Front the workload with a load balancer, application gateway or Bastion where possible and remove the direct public IP.",
    evaluate: (r, ctx) => {
      const nics = ctx.relationships.filter(
        (rel) =>
          rel.type === "attached_to" &&
          rel.targetId === r.id &&
          ctx.resourcesById.get(rel.sourceId)?.providerType ===
            "microsoft.network/networkinterfaces",
      );
      if (nics.length === 0) return { result: "not_applicable" };
      const nicIds = new Set(nics.map((n) => n.sourceId));
      const pips = ctx.relationships.filter(
        (rel) =>
          rel.type === "attached_to" &&
          nicIds.has(rel.targetId) &&
          ctx.resourcesById.get(rel.sourceId)?.providerType ===
            "microsoft.network/publicipaddresses",
      );
      return pips.length
        ? {
            result: "fail",
            evidence: { publicIps: pips.map((x) => ctx.resourcesById.get(x.sourceId)?.name) },
          }
        : { result: "pass" };
    },
  },
  {
    id: "vm.no_backup",
    title: "Virtual machine is not protected by Azure Backup",
    severity: "medium",
    appliesTo: ["microsoft.compute/virtualmachines"],
    description: "No backup protection was found for this virtual machine.",
    risk: "Without backups, ransomware, accidental deletion or disk corruption can cause permanent data loss.",
    remediation:
      "Enable Azure Backup with a Recovery Services vault policy appropriate to the workload's recovery objectives.",
    evaluate: (r) => {
      const v = p(r, "_cloudledger.backupProtected");
      if (v === undefined) return unknown("backup protection status");
      return v === false
        ? { result: "fail", evidence: { backupProtected: false } }
        : { result: "pass" };
    },
  },
  {
    id: "aks.rbac_disabled",
    title: "AKS cluster has Kubernetes RBAC disabled",
    severity: "high",
    appliesTo: ["microsoft.containerservice/managedclusters"],
    description: "Kubernetes role-based access control is not enabled.",
    risk: "All authenticated users have broad cluster permissions.",
    remediation:
      "RBAC cannot be enabled in place; plan a migration to a new cluster with RBAC and Microsoft Entra integration.",
    evaluate: (r) => {
      const v = p(r, "enableRBAC");
      if (v === undefined) return unknown("enableRBAC");
      return v === false ? { result: "fail" } : { result: "pass" };
    },
  },
  {
    id: "aks.public_api_server",
    title: "AKS API server is publicly accessible without IP restrictions",
    severity: "medium",
    appliesTo: ["microsoft.containerservice/managedclusters"],
    description: "The cluster is not private and no authorized IP ranges restrict the API server.",
    risk: "The Kubernetes API endpoint is reachable from the internet.",
    remediation: "Configure authorized IP ranges or use a private cluster.",
    evaluate: (r) => {
      const priv = p(r, "apiServerAccessProfile.enablePrivateCluster");
      const ranges = p(r, "apiServerAccessProfile.authorizedIPRanges");
      if (priv === true) return { result: "pass" };
      if (priv === undefined && ranges === undefined) return unknown("apiServerAccessProfile");
      return Array.isArray(ranges) && ranges.length > 0
        ? { result: "pass" }
        : { result: "fail", evidence: { privateCluster: false, authorizedIPRanges: [] } };
    },
  },
  {
    id: "acr.admin_user",
    title: "Container registry admin user is enabled",
    severity: "medium",
    appliesTo: ["microsoft.containerregistry/registries"],
    description: "The registry's shared admin account is enabled.",
    risk: "The admin account uses shared credentials with full push/pull rights and no per-user audit trail.",
    remediation: "Disable the admin user and use Microsoft Entra identities or scoped tokens.",
    evaluate: (r) => {
      const v = p(r, "adminUserEnabled");
      if (v === undefined) return unknown("adminUserEnabled");
      return v === true ? { result: "fail" } : { result: "pass" };
    },
  },
  {
    id: "monitoring.no_diagnostics",
    title: "No diagnostic settings on a sensitive resource",
    severity: "low",
    appliesTo: [
      "microsoft.keyvault/vaults",
      "microsoft.sql/servers",
      "microsoft.network/networksecuritygroups",
    ],
    description:
      "No diagnostic setting sends this resource's logs to a workspace, storage account or event hub.",
    risk: "Security investigations lack audit logs (for example Key Vault access events).",
    remediation:
      "Create a diagnostic setting that sends audit and security log categories to Log Analytics.",
    evaluate: (r) => {
      const v = p(r, "_cloudledger.diagnosticSettingsCount");
      if (typeof v !== "number") return unknown("diagnostic settings");
      return v === 0
        ? { result: "fail", evidence: { diagnosticSettings: 0 } }
        : { result: "pass", evidence: { diagnosticSettings: v } };
    },
  },
];

export interface Evaluation {
  rule: SecurityRule;
  resource: Resource;
  outcome: RuleOutcome;
}

export function evaluateResources(
  resources: readonly Resource[],
  relationships: readonly Relationship[],
): Evaluation[] {
  const ctx: RuleContext = {
    relationships,
    resourcesById: new Map(resources.map((r) => [r.id, r])),
  };
  const out: Evaluation[] = [];
  for (const resource of resources) {
    if (resource.deletedAt) continue;
    const type = resource.providerType.toLowerCase();
    for (const rule of SECURITY_RULES) {
      if (!rule.appliesTo.includes(type)) continue;
      out.push({ rule, resource, outcome: rule.evaluate(resource, ctx) });
    }
  }
  return out;
}

export function findingDedupeKey(ruleId: string, resource: Pick<Resource, "externalId">): string {
  return `${ruleId}:${resource.externalId.toLowerCase()}`.slice(0, 300);
}

export interface FindingDraft {
  dedupeKey: string;
  ruleId: string;
  resourceId: string;
  clientId: string;
  subscriptionId: string;
  title: string;
  severity: Severity;
  description: string;
  risk: string;
  remediation: string;
  evidence: Record<string, unknown>;
  portalUrl: string | null;
}

export function toFindingDraft(e: Evaluation, tenantId?: string | null): FindingDraft {
  return {
    dedupeKey: findingDedupeKey(e.rule.id, e.resource),
    ruleId: e.rule.id,
    resourceId: e.resource.id,
    clientId: e.resource.clientId,
    subscriptionId: e.resource.subscriptionId,
    title: e.rule.title,
    severity: e.rule.severity,
    description: e.rule.description,
    risk: e.rule.risk,
    remediation: e.rule.remediation,
    evidence: e.outcome.evidence ?? {},
    portalUrl: portalUrl(e.resource.provider, e.resource.externalId, tenantId),
  };
}

export type FindingAction =
  | { kind: "create"; draft: FindingDraft }
  | { kind: "observe"; id: string; evidence: Record<string, unknown> }
  | { kind: "reopen"; id: string; evidence: Record<string, unknown> }
  | { kind: "resolve"; id: string };

const ACTIVE: ReadonlySet<FindingStatus> = new Set(["open", "acknowledged", "in_progress"]);

/**
 * Reconciles evaluations with existing findings (by dedupe key):
 * - fail + none → create; fail + active → observe; fail + resolved → reopen;
 *   fail + accepted_risk/false_positive → observe (user decision preserved)
 * - pass + active → resolve (verified by configuration)
 * - unknown / not_applicable → no change: missing evidence never resolves a finding.
 * Only evaluations from a COMPLETE inventory snapshot may be passed in.
 */
export function reconcileFindings(
  evaluations: readonly Evaluation[],
  existing: ReadonlyMap<string, Pick<Finding, "id" | "status">>,
  tenantId?: string | null,
): FindingAction[] {
  const actions: FindingAction[] = [];
  for (const e of evaluations) {
    const key = findingDedupeKey(e.rule.id, e.resource);
    const current = existing.get(key);
    if (e.outcome.result === "fail") {
      if (!current) actions.push({ kind: "create", draft: toFindingDraft(e, tenantId) });
      else if (current.status === "resolved")
        actions.push({ kind: "reopen", id: current.id, evidence: e.outcome.evidence ?? {} });
      else actions.push({ kind: "observe", id: current.id, evidence: e.outcome.evidence ?? {} });
    } else if (e.outcome.result === "pass" && current && ACTIVE.has(current.status)) {
      actions.push({ kind: "resolve", id: current.id });
    }
  }
  return actions;
}

export const SEVERITY_WEIGHT: Record<Severity, number> = {
  critical: 10,
  high: 6,
  medium: 3,
  low: 1,
  informational: 0,
};

export interface PostureScore {
  /** 0–100, or null when nothing could be assessed. */
  score: number | null;
  assessed: number;
  passed: number;
  failed: number;
  unknown: number;
  notApplicable: number;
  /** Share of applicable checks that produced a pass/fail verdict. */
  coverage: number | null;
}

/**
 * CloudLedger posture score (NOT Microsoft Secure Score):
 *   score = 100 × (1 − Σ weight(failed) / Σ weight(assessed))
 * using severity weights critical 10, high 6, medium 3, low 1, informational 0, over checks
 * with a pass or fail result. Unknown and not-applicable checks are excluded and reported as
 * coverage. Findings the user accepted as risk or marked false positive count as passed.
 */
export function postureScore(
  evaluations: readonly Pick<Evaluation, "rule" | "outcome">[],
  acceptedRuleKeys: ReadonlySet<string> = new Set(),
  keyOf?: (e: Evaluation) => string,
): PostureScore {
  let wAssessed = 0;
  let wFailed = 0;
  let passed = 0;
  let failed = 0;
  let unknownCount = 0;
  let na = 0;
  for (const e of evaluations) {
    const w = SEVERITY_WEIGHT[e.rule.severity];
    const result = e.outcome.result;
    if (result === "unknown") unknownCount++;
    else if (result === "not_applicable") na++;
    else {
      const accepted = keyOf ? acceptedRuleKeys.has(keyOf(e as Evaluation)) : false;
      wAssessed += w;
      if (result === "fail" && !accepted) {
        failed++;
        wFailed += w;
      } else passed++;
    }
  }
  const assessed = passed + failed;
  const applicable = assessed + unknownCount;
  return {
    score:
      wAssessed === 0 ? (assessed > 0 ? 100 : null) : Math.round(100 * (1 - wFailed / wAssessed)),
    assessed,
    passed,
    failed,
    unknown: unknownCount,
    notApplicable: na,
    coverage: applicable === 0 ? null : assessed / applicable,
  };
}

export function ruleById(id: string): SecurityRule | undefined {
  return SECURITY_RULES.find((r) => r.id === id);
}

/**
 * Posture totals persisted in `sync_jobs.stats` by every sync that evaluated security rules
 * (keys below). Totals from several connections can be combined, and findings accepted as
 * risk after the sync are credited back without re-reading resource configuration.
 */
export const POSTURE_KEYS = {
  weightAssessed: "posture_weight_assessed",
  weightFailed: "posture_weight_failed",
  passed: "posture_passed",
  failed: "posture_failed",
  unknown: "posture_unknown",
  notApplicable: "posture_not_applicable",
} as const;

export function postureStats(
  evaluations: readonly Pick<Evaluation, "rule" | "outcome">[],
): Record<string, number> {
  const out = {
    [POSTURE_KEYS.weightAssessed]: 0,
    [POSTURE_KEYS.weightFailed]: 0,
    [POSTURE_KEYS.passed]: 0,
    [POSTURE_KEYS.failed]: 0,
    [POSTURE_KEYS.unknown]: 0,
    [POSTURE_KEYS.notApplicable]: 0,
  };
  for (const e of evaluations) {
    const w = SEVERITY_WEIGHT[e.rule.severity];
    const r = e.outcome.result;
    if (r === "unknown") out[POSTURE_KEYS.unknown]!++;
    else if (r === "not_applicable") out[POSTURE_KEYS.notApplicable]!++;
    else {
      out[POSTURE_KEYS.weightAssessed]! += w;
      if (r === "fail") {
        out[POSTURE_KEYS.failed]!++;
        out[POSTURE_KEYS.weightFailed]! += w;
      } else out[POSTURE_KEYS.passed]!++;
    }
  }
  return out;
}

export function hasPostureStats(stats: Record<string, number> | null | undefined): boolean {
  return !!stats && typeof stats[POSTURE_KEYS.weightAssessed] === "number";
}

/**
 * Combines persisted posture totals. `accepted` lists CloudLedger findings that are
 * currently accepted as risk or marked false positive; they count as passed.
 */
export function combinePosture(
  stats: readonly Record<string, number>[],
  accepted: readonly { severity: Severity }[] = [],
): PostureScore {
  let wAssessed = 0;
  let wFailed = 0;
  let passed = 0;
  let failed = 0;
  let unknownCount = 0;
  let na = 0;
  for (const s of stats) {
    if (!hasPostureStats(s)) continue;
    wAssessed += s[POSTURE_KEYS.weightAssessed] ?? 0;
    wFailed += s[POSTURE_KEYS.weightFailed] ?? 0;
    passed += s[POSTURE_KEYS.passed] ?? 0;
    failed += s[POSTURE_KEYS.failed] ?? 0;
    unknownCount += s[POSTURE_KEYS.unknown] ?? 0;
    na += s[POSTURE_KEYS.notApplicable] ?? 0;
  }
  for (const a of accepted) {
    if (failed === 0) break;
    wFailed = Math.max(0, wFailed - SEVERITY_WEIGHT[a.severity]);
    failed--;
    passed++;
  }
  const assessed = passed + failed;
  const applicable = assessed + unknownCount;
  return {
    score:
      wAssessed === 0 ? (assessed > 0 ? 100 : null) : Math.round(100 * (1 - wFailed / wAssessed)),
    assessed,
    passed,
    failed,
    unknown: unknownCount,
    notApplicable: na,
    coverage: applicable === 0 ? null : assessed / applicable,
  };
}
