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
  /** Resources by lower-cased provider id (ARM id), for evidence that references them. */
  resourcesByExternalId?: ReadonlyMap<string, Resource>;
}

export interface RuleOutcome {
  result: CheckResult;
  evidence?: Record<string, unknown>;
}

/** An official Microsoft source a rule is based on. */
export interface RuleSource {
  title: string;
  url: string;
}

/**
 * A CloudLedger security rule (F-08). Every rule records the official Microsoft sources it
 * follows (opened and checked on `verifiedOn`), the evidence it reads, where it applies, the
 * documented exceptions and why it has its severity. Severities are CloudLedger-defined, not
 * Microsoft scores.
 */
export interface SecurityRule {
  id: string;
  title: string;
  severity: Severity;
  appliesTo: readonly string[];
  description: string;
  risk: string;
  remediation: string;
  sources: readonly RuleSource[];
  /** Date the sources were last checked against this rule (YYYY-MM-DD). */
  verifiedOn: string;
  /** Properties or collected evidence the rule reads, and how a missing value is treated. */
  evidence: string;
  applicability: string;
  exceptions: string;
  severityRationale: string;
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

const VERIFIED = "2026-12-07";
const p = (r: Resource, path: string) => getPath(r.properties, path);

/**
 * Unknown with the reason: the value was not returned, was null, could not be collected
 * (`_cloudledger.unavailable`), or is not a value the rule recognizes (F-19). Unknown never
 * creates or resolves a finding.
 */
function unknownFor(r: Resource, path: string, value?: unknown): RuleOutcome {
  const collected = path.startsWith("_cloudledger.") ? path.split(".")[1]! : null;
  const unavailable = collected ? p(r, `_cloudledger.unavailable.${collected}`) : undefined;
  if (typeof unavailable === "string")
    return { result: "unknown", evidence: { missing: path, reason: unavailable } };
  if (value === undefined) return { result: "unknown", evidence: { missing: path } };
  if (value === null) return { result: "unknown", evidence: { missing: path, value: null } };
  return {
    result: "unknown",
    evidence: { unrecognized: path, value: JSON.stringify(value).slice(0, 200) },
  };
}

/** The canonical spelling of `v` among `allowed` (case-insensitive), or null. */
function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  if (typeof v !== "string") return null;
  const key = v.replace(/\s/g, "").toLowerCase();
  return allowed.find((a) => a.replace(/\s/g, "").toLowerCase() === key) ?? null;
}

/**
 * A strict boolean rule: an explicit `failWhen` fails, the opposite boolean passes, anything
 * else (missing, null, a string, a number) is unknown (F-19).
 */
function booleanRule(path: string, failWhen: boolean) {
  return (r: Resource): RuleOutcome => {
    const v = p(r, path);
    const name = path.split(".").pop()!;
    if (v === failWhen) return { result: "fail", evidence: { [name]: v } };
    if (v === !failWhen) return { result: "pass", evidence: { [name]: v } };
    return unknownFor(r, path, v);
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v != null && typeof v === "object" && !Array.isArray(v);

// --- IPv4 helpers -------------------------------------------------------------------------

function ipv4(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((x) => x > 255)) return null;
  return ((parts[0]! * 256 + parts[1]!) * 256 + parts[2]!) * 256 + parts[3]!;
}

const IP_1_0_0_0 = ipv4("1.0.0.0")!;
const IP_223_255_255_255 = ipv4("223.255.255.255")!;

/** A CIDR (`a.b.c.d/n`) or single IPv4 address, or an IPv6 prefix. */
function validCidr(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const [addr, bits, extra] = v.trim().split("/");
  if (extra !== undefined || !addr) return false;
  if (addr.includes(":"))
    return /^[0-9a-f:]+$/i.test(addr) && (bits === undefined || /^\d+$/.test(bits));
  if (ipv4(addr) === null) return false;
  return bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= 32);
}

// --- NSG ------------------------------------------------------------------------------------

const MGMT_PORTS: readonly [number, string][] = [
  [22, "SSH"],
  [3389, "RDP"],
  [5985, "WinRM"],
  [5986, "WinRM"],
];

const NSG_PROTOCOLS = ["*", "Tcp", "Udp", "Icmp", "Esp", "Ah"] as const;
const PORT_RANGE = /^(\*|\d{1,5}(-\d{1,5})?)$/;

interface NsgRule {
  name: string;
  access: "Allow" | "Deny";
  direction: "Inbound" | "Outbound";
  priority: number;
  protocol: (typeof NSG_PROTOCOLS)[number];
  sources: string[];
  ports: string[];
  /** How the rule's sources cover internet traffic of each address family. */
  source: Record<Family, Cover>;
  /** How the rule's destinations cover each address family. */
  destination: Record<Family, Cover>;
  /** Whether the rule matches every source port. */
  allSourcePorts: boolean;
  /**
   * Whether the destination and source-port fields were returned and every value has a
   * documented form (CX-VREM-R2-01c). An allow from the whole internet with unreadable fields
   * is unknown, never a definite fail or pass.
   */
  complete: boolean;
}

/**
 * Azure matches the five-tuple (source, source port, destination, destination port,
 * protocol) and stops at the first rule that matches the traffic (Microsoft, NSG overview).
 * Coverage is judged per address family (CX-VREM-R-01): `all` of the family, `some` of it,
 * `none`, or `maybe` all of it where it cannot be established: the Internet service tag for
 * IPv6 (not documented), and any value that is not one of the documented forms (Any or *, an
 * IP address or CIDR block, a service tag name; CX-VREM-R2-01b). Other service tags,
 * application security groups and specific prefixes are `some`. Only `all` proves that a deny
 * blocks a later allow or that an allow exposes a port; `maybe` never gives pass or fail.
 */
type Family = "IPv4" | "IPv6";
type Cover = "all" | "maybe" | "some" | "none";
const FAMILIES: readonly Family[] = ["IPv4", "IPv6"];
const ANY_SOURCE_PORT = new Set(["*", "0-65535"]);
const RANK: Record<Cover, number> = { none: 0, some: 1, maybe: 2, all: 3 };

function prefixCover(value: string, family: Family, role: "source" | "destination"): Cover {
  const v = value.trim().toLowerCase();
  if (v === "*" || v === "any") return "all";
  if (v === "0.0.0.0/0") return family === "IPv4" ? "all" : "none";
  if (v === "::/0") return family === "IPv6" ? "all" : "none";
  // "The IP address space that's outside the virtual network and reachable by the public
  // internet" (service tags overview); its IPv6 coverage is not documented.
  if (v === "internet")
    return role === "destination" ? "some" : family === "IPv4" ? "all" : "maybe";
  if (isIpv6Prefix(v)) return family === "IPv6" ? "some" : "none";
  if (isIpv4Prefix(v)) return family === "IPv4" ? "some" : "none";
  // Service tag names (VirtualNetwork, AzureLoadBalancer, Storage.WestEurope, ...).
  if (SERVICE_TAG.test(v)) return "some";
  return "maybe"; // not a documented form: unreadable
}

const SERVICE_TAG = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/** An IPv4 address or CIDR block. */
function isIpv4Prefix(v: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(v);
  return (
    !!m &&
    m.slice(1, 5).every((o) => Number(o) <= 255) &&
    (m[5] === undefined || Number(m[5]) <= 32)
  );
}

/** An IPv6 address or CIDR block (shape only). */
function isIpv6Prefix(v: string): boolean {
  const m = /^([0-9a-f:.]+)(?:\/(\d{1,3}))?$/.exec(v);
  return !!m && m[1]!.includes(":") && (m[2] === undefined || Number(m[2]) <= 128);
}

/** Whether every value of a returned list has a documented form. */
function readableList(values: readonly string[] | null, asgs: unknown): boolean {
  if (values === null) return false;
  if (values.length === 0) return Array.isArray(asgs) && asgs.length > 0;
  return values.every((v) => prefixCover(v, "IPv4", "destination") !== "maybe");
}

/** The widest coverage of a list of prefixes (plus application security groups) per family. */
function cover(
  values: readonly string[] | null,
  asgs: unknown,
  role: "source" | "destination",
): Record<Family, Cover> {
  const out = { IPv4: "none", IPv6: "none" } as Record<Family, Cover>;
  for (const f of FAMILIES) {
    // Missing or malformed prefixes may match some traffic of either family.
    if (values === null || (values.length === 0 && !(Array.isArray(asgs) && asgs.length))) {
      out[f] = "some";
      continue;
    }
    for (const v of values) {
      const c = prefixCover(v, f, role);
      if (RANK[c] > RANK[out[f]]) out[f] = c;
    }
    if (Array.isArray(asgs) && asgs.length > 0 && out[f] === "none") out[f] = "some";
  }
  return out;
}

/** The singular and plural forms of a rule field, or null when the plural form is malformed. */
function stringList(single: unknown, plural: unknown): string[] | null {
  if (plural !== undefined && plural !== null && !Array.isArray(plural)) return null;
  const values = [
    ...(typeof single === "string" && single !== "" ? [single] : []),
    ...((Array.isArray(plural) ? plural : []) as unknown[]),
  ];
  return values.every((v) => typeof v === "string") ? (values as string[]) : null;
}

/** One security rule, or null when a field needed to place it in the order is malformed. */
function nsgRule(raw: unknown): NsgRule | null {
  const field = (k: string) => getPath(raw, `properties.${k}`) ?? getPath(raw, k);
  const access = oneOf(field("access"), ["Allow", "Deny"] as const);
  const direction = oneOf(field("direction"), ["Inbound", "Outbound"] as const);
  const priority = field("priority");
  const protocol = oneOf(field("protocol"), NSG_PROTOCOLS);
  if (!access || !direction || !protocol) return null;
  if (typeof priority !== "number" || !Number.isInteger(priority)) return null;
  const single = field("sourceAddressPrefix");
  const plural = field("sourceAddressPrefixes");
  const asgs = field("sourceApplicationSecurityGroups");
  if (plural !== undefined && plural !== null && !Array.isArray(plural)) return null;
  const sources = [
    ...(typeof single === "string" && single !== "" ? [single] : []),
    ...((Array.isArray(plural) ? plural : []) as unknown[]),
  ];
  if (sources.some((s) => typeof s !== "string")) return null;
  if (sources.length === 0 && !(Array.isArray(asgs) && asgs.length > 0)) return null;
  const portSingle = field("destinationPortRange");
  const portPlural = field("destinationPortRanges");
  if (portPlural !== undefined && portPlural !== null && !Array.isArray(portPlural)) return null;
  const ports = [
    ...(typeof portSingle === "string" && portSingle !== "" ? [portSingle] : []),
    ...((Array.isArray(portPlural) ? portPlural : []) as unknown[]),
  ];
  if (ports.length === 0 || ports.some((x) => typeof x !== "string" || !PORT_RANGE.test(x)))
    return null;
  const destinations = stringList(
    field("destinationAddressPrefix"),
    field("destinationAddressPrefixes"),
  );
  const sourcePorts = stringList(field("sourcePortRange"), field("sourcePortRanges"));
  const destinationAsgs = field("destinationApplicationSecurityGroups");
  const name = getPath(raw, "name");
  return {
    name: typeof name === "string" ? name : "(unnamed)",
    access,
    direction,
    priority,
    protocol,
    sources: sources as string[],
    ports: ports as string[],
    source: cover(sources as string[], asgs, "source"),
    destination: cover(destinations, destinationAsgs, "destination"),
    // Missing or malformed source ports may match only some of them.
    allSourcePorts: (sourcePorts ?? []).some((x) => ANY_SOURCE_PORT.has(x.trim())),
    complete:
      readableList(destinations, destinationAsgs) &&
      sourcePorts !== null &&
      sourcePorts.length > 0 &&
      sourcePorts.every((x) => PORT_RANGE.test(x.trim())),
  };
}

function portIncludes(range: string, port: number): boolean {
  if (range === "*") return true;
  const [a, b] = range.split("-").map((x) => Number.parseInt(x, 10));
  if (a === undefined || Number.isNaN(a)) return false;
  return b === undefined || Number.isNaN(b) ? a === port : port >= a && port <= b;
}

// --- Diagnostics ----------------------------------------------------------------------------

/** Log categories that carry each type's security events (Microsoft per-service docs). */
const SECURITY_LOG_CATEGORIES: Record<string, readonly string[]> = {
  "microsoft.keyvault/vaults": ["AuditEvent"],
  "microsoft.network/networksecuritygroups": [
    "NetworkSecurityGroupEvent",
    "NetworkSecurityGroupRuleCounter",
  ],
};

function diagnosticsOutcome(r: Resource): RuleOutcome {
  const wanted = SECURITY_LOG_CATEGORIES[r.providerType.toLowerCase()] ?? [];
  const settings = p(r, "_cloudledger.diagnosticSettings");
  if (!Array.isArray(settings)) return unknownFor(r, "_cloudledger.diagnosticSettings", settings);
  let unrecognizedGroup: string | null = null;
  // A relevant log entry whose `enabled` flag is not a boolean (CX-VREM4-03), or an enabled
  // entry whose category and category group are both unreadable (CX-VREM-R2-02).
  let unreadableFlag: unknown = undefined;
  // A setting whose destination or log list could not be read (CX-VREM-R-02).
  let incomplete: unknown = undefined;
  for (const s of settings) {
    const logs = getPath(s, "logs");
    const destination = getPath(s, "destination");
    // Another setting may still prove compliance; this one can never prove non-compliance.
    if (!Array.isArray(logs) || destination !== true) {
      if (incomplete === undefined) incomplete = s ?? null;
      continue;
    }
    for (const l of logs) {
      const enabled = getPath(l, "enabled");
      const category = getPath(l, "category");
      const group = getPath(l, "categoryGroup");
      if (typeof enabled !== "boolean") {
        const relevant =
          typeof group === "string" ||
          typeof category !== "string" ||
          wanted.some((w) => w.toLowerCase() === category.toLowerCase());
        if (relevant && unreadableFlag === undefined) unreadableFlag = l ?? null;
        continue;
      }
      if (!enabled) continue;
      // Enabled, but what it collects is not known: it may be the wanted category or allLogs.
      if (typeof category !== "string" && typeof group !== "string") {
        if (unreadableFlag === undefined) unreadableFlag = l ?? null;
        continue;
      }
      if (
        typeof category === "string" &&
        wanted.some((w) => w.toLowerCase() === category.toLowerCase())
      )
        return { result: "pass", evidence: { setting: getPath(s, "name"), category } };
      if (typeof group === "string" && group.toLowerCase() === "alllogs")
        return { result: "pass", evidence: { setting: getPath(s, "name"), categoryGroup: group } };
      if (typeof group === "string") unrecognizedGroup = group;
    }
  }
  // A setting or relevant entry that could not be read: not judged.
  if (incomplete !== undefined) return unknownFor(r, "_cloudledger.diagnosticSettings", incomplete);
  if (unreadableFlag !== undefined)
    return unknownFor(r, "_cloudledger.diagnosticSettings", unreadableFlag);
  // A category group whose contents CloudLedger has not verified for this type: not judged.
  if (unrecognizedGroup) return unknownFor(r, "_cloudledger.diagnosticSettings", unrecognizedGroup);
  return {
    result: "fail",
    evidence: { diagnosticSettings: settings.length, requiredCategories: wanted },
  };
}

function sqlAuditingOutcome(r: Resource): RuleOutcome {
  const state = oneOf(p(r, "_cloudledger.sqlAuditing.state"), ["Enabled", "Disabled"] as const);
  if (!state)
    return unknownFor(r, "_cloudledger.sqlAuditing", p(r, "_cloudledger.sqlAuditing.state"));
  return state === "Enabled"
    ? { result: "pass", evidence: { serverAuditing: state } }
    : { result: "fail", evidence: { serverAuditing: state } };
}

// --- SQL network ----------------------------------------------------------------------------

/** Public network access of a SQL server, or an outcome when it decides the rule. */
function sqlAccess(r: Resource): RuleOutcome | null {
  const v = p(r, "publicNetworkAccess");
  const access = oneOf(v, ["Enabled", "Disabled", "SecuredByPerimeter"] as const);
  if (access === "Disabled")
    return {
      result: "pass",
      evidence: {
        publicNetworkAccess: access,
        note: "Connections from public endpoints are denied; firewall rules do not apply.",
      },
    };
  if (access === "SecuredByPerimeter")
    return {
      result: "unknown",
      evidence: {
        publicNetworkAccess: access,
        reason:
          "Access is governed by network security perimeter rules, which CloudLedger does not read.",
      },
    };
  if (access === "Enabled") return null;
  return unknownFor(r, "publicNetworkAccess", v);
}

interface FirewallRule {
  name: string;
  start: number;
  end: number;
  startIpAddress: string;
  endIpAddress: string;
}

/**
 * The server's readable firewall rules and, if any rule could not be read, an unknown outcome
 * naming it; or only an unknown outcome when the list itself was not collected. Firewall rules
 * only allow (no priority, no deny), so a readable rule's exposure stands whatever another rule
 * says; an unreadable rule only prevents a pass (CX-R2-03).
 */
function sqlFirewall(
  r: Resource,
): { rules: FirewallRule[]; unreadable: RuleOutcome | null } | RuleOutcome {
  const rules = p(r, "_cloudledger.sqlFirewall.rules");
  if (!Array.isArray(rules)) return unknownFor(r, "_cloudledger.sqlFirewall", rules);
  const out: FirewallRule[] = [];
  let unreadable: RuleOutcome | null = null;
  for (const fr of rules) {
    const startIpAddress = getPath(fr, "startIpAddress");
    const endIpAddress = getPath(fr, "endIpAddress");
    const start = ipv4(startIpAddress);
    const end = ipv4(endIpAddress);
    if (start === null || end === null) {
      unreadable ??= unknownFor(r, "_cloudledger.sqlFirewall", fr);
      continue;
    }
    const name = getPath(fr, "name");
    out.push({
      name: typeof name === "string" ? name : "(unnamed)",
      start,
      end,
      startIpAddress: startIpAddress as string,
      endIpAddress: endIpAddress as string,
    });
  }
  return { rules: out, unreadable };
}

// --- Sources ---------------------------------------------------------------------------------

const SRC = {
  storageAnonymous: {
    title: "Remediate anonymous read access to blob data (Azure Resource Manager deployments)",
    url: "https://learn.microsoft.com/en-us/azure/storage/blobs/anonymous-read-access-prevent",
  },
  storagePolicyAnonymous: {
    title: "Azure Policy built-in: Storage account public access should be disallowed",
    url: "https://github.com/Azure/azure-policy/blob/master/built-in-policies/policyDefinitions/Storage/ASC_Storage_DisallowPublicBlobAccess_Audit.json",
  },
  storageSecureTransfer: {
    title: "Require secure transfer to ensure secure connections",
    url: "https://learn.microsoft.com/en-us/azure/storage/common/storage-require-secure-transfer",
  },
  storageTls: {
    title: "Enforce a minimum required version of TLS for requests to a storage account",
    url: "https://learn.microsoft.com/en-us/azure/storage/common/transport-layer-security-configure-minimum-version",
  },
  storagePolicyTls: {
    title: "Azure Policy built-in: Storage accounts should have the specified minimum TLS version",
    url: "https://github.com/Azure/azure-policy/blob/master/built-in-policies/policyDefinitions/Storage/StorageAccountMinimumTLSVersion_Audit.json",
  },
  storageRest: {
    title: "Storage Accounts – Get Properties (REST)",
    url: "https://learn.microsoft.com/en-us/rest/api/storagerp/storage-accounts/get-properties",
  },
  storagePerimeter: {
    title: "Network security perimeter for Azure Storage",
    url: "https://learn.microsoft.com/en-us/azure/storage/common/storage-network-security-perimeter",
  },
  sqlFirewall: {
    title: "Azure SQL Database and Azure Synapse IP firewall rules",
    url: "https://learn.microsoft.com/en-us/azure/azure-sql/database/firewall-configure?view=azuresql",
  },
  sqlFirewallRest: {
    title: "Firewall Rules – List By Server (REST, 2023-08-01)",
    url: "https://learn.microsoft.com/en-us/rest/api/sql/firewall-rules/list-by-server?view=rest-sql-2023-08-01",
  },
  sqlConnectivity: {
    title: "Azure SQL connectivity settings",
    url: "https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings?view=azuresql",
  },
  sqlAuditing: {
    title: "Auditing for Azure SQL Database and Azure Synapse Analytics",
    url: "https://learn.microsoft.com/en-us/azure/azure-sql/database/auditing-overview?view=azuresql",
  },
  sqlAuditingRest: {
    title: "Server Blob Auditing Policies – Get (REST, 2023-08-01)",
    url: "https://learn.microsoft.com/en-us/rest/api/sql/server-blob-auditing-policies/get?view=rest-sql-2023-08-01",
  },
  appTls: {
    title: "Azure App Service TLS overview",
    url: "https://learn.microsoft.com/en-us/azure/app-service/overview-tls",
  },
  appHttps: {
    title: "Secure a custom DNS name with a TLS/SSL binding in Azure App Service",
    url: "https://learn.microsoft.com/en-us/azure/app-service/configure-ssl-bindings",
  },
  appConfigRest: {
    title: "Web Apps – Get Configuration (REST)",
    url: "https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/get-configuration",
  },
  appFtp: {
    title: "Deploy your app to Azure App Service using FTP/S",
    url: "https://learn.microsoft.com/en-us/azure/app-service/deploy-ftp",
  },
  appIdentity: {
    title: "Use managed identities for App Service and Azure Functions",
    url: "https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity",
  },
  kvRest: {
    title: "Vaults – Get (Key Vault REST, 2024-11-01)",
    url: "https://learn.microsoft.com/en-us/rest/api/keyvault/keyvault/vaults/get",
  },
  kvPolicy: {
    title: "Integrate Azure Key Vault with Azure Policy",
    url: "https://learn.microsoft.com/en-us/azure/key-vault/general/azure-policy",
  },
  kvLogging: {
    title: "Azure Key Vault logging",
    url: "https://learn.microsoft.com/en-us/azure/key-vault/general/logging",
  },
  nsgOverview: {
    title: "Network security groups overview",
    url: "https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview",
  },
  nsgRest: {
    title: "Network Security Groups – Get (REST)",
    url: "https://learn.microsoft.com/en-us/rest/api/virtualnetwork/network-security-groups/get",
  },
  nsgLogging: {
    title: "Resource logging for a network security group",
    url: "https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-nsg-manage-log",
  },
  nicRest: {
    title: "Network Interfaces – Get (REST)",
    url: "https://learn.microsoft.com/en-us/rest/api/virtualnetwork/network-interfaces/get",
  },
  vmRest: {
    title: "Virtual Machines – Get (REST)",
    url: "https://learn.microsoft.com/en-us/rest/api/compute/virtual-machines/get",
  },
  argOverview: {
    title: "Azure Resource Graph overview",
    url: "https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview",
  },
  vmNetwork: {
    title: "Run a Windows VM on Azure (reference architecture: network)",
    url: "https://learn.microsoft.com/en-us/azure/architecture/reference-architectures/n-tier/windows-vm",
  },
  backupArg: {
    title: "Query your backups using Azure Resource Graph",
    url: "https://learn.microsoft.com/en-us/azure/backup/query-backups-using-azure-resource-graph",
  },
  backupMatrix: {
    title: "Support matrix for Azure VM backups",
    url: "https://learn.microsoft.com/en-us/azure/backup/backup-support-matrix-iaas",
  },
  aksRest: {
    title: "Managed Clusters – Get (AKS REST)",
    url: "https://learn.microsoft.com/en-us/rest/api/aks/managed-clusters/get",
  },
  aksIdentity: {
    title: "Access and identity options for Azure Kubernetes Service",
    url: "https://learn.microsoft.com/en-us/azure/aks/concepts-identity",
  },
  aksRanges: {
    title: "Secure access to the API server using authorized IP address ranges in AKS",
    url: "https://learn.microsoft.com/en-us/azure/aks/api-server-authorized-ip-ranges",
  },
  aksPrivate: {
    title: "Create a private Azure Kubernetes Service cluster",
    url: "https://learn.microsoft.com/en-us/azure/aks/private-clusters",
  },
  acrAuth: {
    title: "Authenticate with an Azure container registry (admin account)",
    url: "https://learn.microsoft.com/en-us/azure/container-registry/container-registry-authentication",
  },
  diagnosticsRest: {
    title: "Diagnostic Settings – List (REST, 2021-05-01-preview)",
    url: "https://learn.microsoft.com/en-us/rest/api/monitor/diagnostic-settings/list",
  },
} as const satisfies Record<string, RuleSource>;

/** Backup protection states of an Azure VM backup item (Azure Backup Resource Graph docs). */
const BACKUP_PROTECTED = ["ProtectionConfigured"] as const;
const BACKUP_STOPPED = ["ProtectionStopped", "SoftDeleted"] as const;

export const SECURITY_RULES: readonly SecurityRule[] = [
  {
    id: "storage.public_blob_access",
    title: "Storage account allows anonymous blob access",
    severity: "high",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description:
      "The storage account does not disallow anonymous (public) read access: containers in it can be configured for anonymous access.",
    risk: "A container set to anonymous access exposes its blobs to anyone on the internet without authentication. This setting allows it; it does not prove a container is public.",
    remediation:
      "Set 'Allow Blob anonymous access' to Disabled in the storage account's Configuration settings unless anonymous access is an explicit requirement. Check first that no application relies on anonymous access.",
    sources: [SRC.storageAnonymous, SRC.storagePolicyAnonymous],
    verifiedOn: VERIFIED,
    evidence:
      "allowBlobPublicAccess. true fails, false passes. Not set (null or absent) is unknown: Microsoft treats an unset value as not disallowing anonymous access, but the presence of other account properties does not prove the provider document was complete, so an omission is not read as unset (CX-VREM4-02). Any other value is unknown.",
    applicability: "Every Azure Resource Manager storage account.",
    exceptions:
      "Accounts that intentionally serve anonymous content (for example public static assets) — accept the finding as risk with a justification.",
    severityRationale:
      "High: anonymous access needs no credentials and data leaks through public containers are a common cause of breaches; the setting is the account-wide control.",
    evaluate: (r) => {
      const v = p(r, "allowBlobPublicAccess");
      if (v === true) return { result: "fail", evidence: { allowBlobPublicAccess: true } };
      if (v === false) return { result: "pass", evidence: { allowBlobPublicAccess: false } };
      return unknownFor(r, "allowBlobPublicAccess", v);
    },
  },
  {
    id: "storage.https_only",
    title: "Storage account accepts insecure HTTP traffic",
    severity: "medium",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description: "Secure transfer required (HTTPS only) is disabled.",
    risk: "Requests and shared access signatures can be sent over HTTP in clear text and intercepted.",
    remediation:
      "Enable 'Secure transfer required' in the storage account's Configuration settings after confirming no client uses HTTP.",
    sources: [SRC.storageSecureTransfer, SRC.storageRest],
    verifiedOn: VERIFIED,
    evidence:
      "supportsHttpsTrafficOnly. false fails, true passes; missing, null or any other value is unknown (Microsoft does not document an unset meaning for current API versions).",
    applicability: "Every storage account. Enabled by default for new accounts (Microsoft).",
    exceptions:
      "Custom domains on blob endpoints served over HTTP; Azure Files over SMB without encryption-capable clients.",
    severityRationale:
      "Medium: interception requires a network position; data and SAS tokens are still exposed in transit.",
    evaluate: booleanRule("supportsHttpsTrafficOnly", false),
  },
  {
    id: "storage.min_tls",
    title: "Storage account minimum TLS version is below TLS 1.2",
    severity: "medium",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description: "The account's minimum TLS version setting is TLS 1.0 or 1.1, or is not set.",
    risk: "The setting does not require TLS 1.2, which Microsoft recommends; older TLS versions have known weaknesses.",
    remediation:
      "Set 'Minimum TLS version' to Version 1.2 in the storage account's Configuration settings after confirming that clients support it.",
    sources: [SRC.storageTls, SRC.storagePolicyTls],
    verifiedOn: VERIFIED,
    evidence:
      "minimumTlsVersion. TLS1_0 or TLS1_1 fails; TLS1_2 or TLS1_3 passes. Not set (null or absent) is unknown: Microsoft documents that an unset value permits TLS 1.0 or greater, but an omission in the returned document is not proof that the value is unset (CX-VREM4-02). Other values are unknown.",
    applicability: "Every storage account.",
    exceptions:
      "Legacy clients that cannot use TLS 1.2 (migrate them before changing the setting).",
    severityRationale:
      "Medium: a weaker protocol is negotiable only by clients that request it; it reduces transport security rather than exposing data directly.",
    evaluate: (r) => {
      const v = p(r, "minimumTlsVersion");
      const tls = oneOf(v, ["TLS1_0", "TLS1_1", "TLS1_2", "TLS1_3"] as const);
      if (tls === "TLS1_0" || tls === "TLS1_1")
        return { result: "fail", evidence: { minimumTlsVersion: tls } };
      if (tls) return { result: "pass", evidence: { minimumTlsVersion: tls } };
      return unknownFor(r, "minimumTlsVersion", v);
    },
  },
  {
    id: "storage.network_open",
    title: "Storage account firewall allows all networks",
    severity: "low",
    appliesTo: ["microsoft.storage/storageaccounts"],
    description:
      "Public network access is Enabled and the storage firewall's default action is Allow, so requests from any network reach the account's endpoints.",
    risk: "Authentication still applies, but leaked keys or SAS tokens can be used from anywhere.",
    remediation:
      "Restrict access in the storage account's Networking settings to selected virtual networks and IP ranges, or disable public network access and use private endpoints. Public access may be intentional for public workloads.",
    sources: [SRC.storageRest, SRC.storagePerimeter],
    verifiedOn: VERIFIED,
    evidence:
      "publicNetworkAccess (Enabled, Disabled, SecuredByPerimeter) and networkAcls.defaultAction (Allow, Deny). Disabled passes; Enabled with Allow fails, with Deny passes. SecuredByPerimeter is unknown: perimeter rules override the storage firewall and CloudLedger does not read them (F-104). Missing or unrecognized values are unknown.",
    applicability: "Every storage account.",
    exceptions:
      "Workloads that must be reachable from the internet; resource instance and trusted-service exceptions are not evaluated.",
    severityRationale:
      "Low: authentication remains required; network restriction is defense in depth.",
    evaluate: (r) => {
      const accessValue = p(r, "publicNetworkAccess");
      const access = oneOf(accessValue, ["Enabled", "Disabled", "SecuredByPerimeter"] as const);
      if (access === "Disabled")
        return { result: "pass", evidence: { publicNetworkAccess: access } };
      if (access === "SecuredByPerimeter")
        return {
          result: "unknown",
          evidence: {
            publicNetworkAccess: access,
            reason:
              "Network security perimeter rules govern access and override the storage firewall; CloudLedger does not read them.",
          },
        };
      if (!access) return unknownFor(r, "publicNetworkAccess", accessValue);
      const defValue = p(r, "networkAcls.defaultAction");
      const def = oneOf(defValue, ["Allow", "Deny"] as const);
      if (!def) return unknownFor(r, "networkAcls.defaultAction", defValue);
      return def === "Allow"
        ? { result: "fail", evidence: { publicNetworkAccess: access, defaultAction: def } }
        : { result: "pass", evidence: { publicNetworkAccess: access, defaultAction: def } };
    },
  },
  {
    id: "sql.firewall_open_to_internet",
    title: "SQL server firewall allows the entire internet",
    severity: "critical",
    appliesTo: ["microsoft.sql/servers"],
    description:
      "Public network access is enabled and a server-level firewall rule covers the whole public IPv4 address space (for example 0.0.0.0–255.255.255.255).",
    risk: "The server endpoint accepts connection attempts from any IP address and is exposed to credential stuffing and brute-force attacks.",
    remediation:
      "Remove the broad rule in the server's Networking settings and allow only required client IP ranges, or disable public network access and use a private endpoint.",
    sources: [SRC.sqlFirewall, SRC.sqlFirewallRest, SRC.sqlConnectivity],
    verifiedOn: VERIFIED,
    evidence:
      "publicNetworkAccess and the server's firewall rules, read from the firewallRules child collection (properties.startIpAddress / endIpAddress, all pages). Disabled passes (public connections are denied). A rule from ≤ 1.0.0.0 to ≥ 223.255.255.255 fails, whatever other rules say (rules only allow; CX-R2-03). Uncollected rules, or without such a rule a malformed address or SecuredByPerimeter, are unknown.",
    applicability: "Azure SQL Database logical servers.",
    exceptions: "None documented; database-level firewall rules are not evaluated.",
    severityRationale:
      "Critical: a directly reachable database endpoint open to every address is a frequent target of automated attacks.",
    evaluate: (r) => {
      const gate = sqlAccess(r);
      if (gate) return gate;
      const firewall = sqlFirewall(r);
      if (!("rules" in firewall)) return firewall;
      const { rules, unreadable } = firewall;
      const open = rules.filter((fr) => fr.start <= IP_1_0_0_0 && fr.end >= IP_223_255_255_255);
      if (open.length)
        return {
          result: "fail",
          evidence: {
            rules: open.map((fr) => `${fr.name} (${fr.startIpAddress}–${fr.endIpAddress})`),
          },
        };
      return unreadable ?? { result: "pass", evidence: { ruleCount: rules.length } };
    },
  },
  {
    id: "sql.allow_azure_services",
    title: "SQL server allows access from all Azure services",
    severity: "medium",
    appliesTo: ["microsoft.sql/servers"],
    description:
      "The 'Allow Azure services and resources to access this server' rule (start and end 0.0.0.0) is enabled.",
    risk: "Connections from any Azure service — including services in other customers' subscriptions — reach the server endpoint. Authentication still applies.",
    remediation:
      "Turn off 'Allow Azure services and resources to access this server' in the server's Networking settings and use virtual network rules or private endpoints for the services that need access.",
    sources: [SRC.sqlFirewall, SRC.sqlFirewallRest],
    verifiedOn: VERIFIED,
    evidence:
      "publicNetworkAccess and the firewallRules child collection. Disabled passes; a rule with start and end 0.0.0.0 fails, whatever other rules say (rules only allow; CX-R2-03). Uncollected rules, or without such a rule a malformed one, are unknown.",
    applicability: "Azure SQL Database logical servers.",
    exceptions:
      "Azure services without virtual network or private endpoint support that must connect to the server.",
    severityRationale:
      "Medium: the exposure is limited to Azure-hosted sources, but it includes other tenants; authentication still applies.",
    evaluate: (r) => {
      const gate = sqlAccess(r);
      if (gate) return gate;
      const firewall = sqlFirewall(r);
      if (!("rules" in firewall)) return firewall;
      const { rules, unreadable } = firewall;
      const azure = rules.find((fr) => fr.start === 0 && fr.end === 0);
      if (azure) return { result: "fail", evidence: { rule: azure.name } };
      return unreadable ?? { result: "pass", evidence: { ruleCount: rules.length } };
    },
  },
  {
    id: "sql.min_tls",
    title: "SQL server accepts TLS versions below 1.2",
    severity: "medium",
    appliesTo: ["microsoft.sql/servers"],
    description:
      "Checks the server's minimal TLS version against Microsoft's current behavior: TLS 1.0 and 1.1 are retired for Azure SQL Database and the lowest supported version is TLS 1.2, so no recognized setting (including the default 'None') accepts an older version.",
    risk: "Older TLS versions have known weaknesses.",
    remediation:
      "No change is needed for TLS 1.0/1.1: Microsoft no longer accepts them. Setting an explicit minimum is optional and cannot be reverted to the default afterwards.",
    sources: [SRC.sqlConnectivity],
    verifiedOn: VERIFIED,
    evidence:
      "minimalTlsVersion (None, 1.0, 1.1, 1.2, 1.3). Every recognized value passes with the effective minimum TLS 1.2 (F-11: 'None' is not a failure). Missing or unrecognized values are unknown.",
    applicability: "Azure SQL Database logical servers.",
    exceptions:
      "None needed: since 31 August 2025 Azure SQL refuses TLS 1.0 and 1.1 for every server, so no server can fail this check.",
    severityRationale:
      "Medium, were an older protocol accepted; currently the platform enforces TLS 1.2.",
    evaluate: (r) => {
      const v = p(r, "minimalTlsVersion");
      const tls = oneOf(v, ["None", "0", "1.0", "1.1", "1.2", "1.3"] as const);
      if (!tls) return unknownFor(r, "minimalTlsVersion", v);
      return {
        result: "pass",
        evidence: {
          minimalTlsVersion: tls,
          effectiveMinimum: tls === "1.3" ? "1.3" : "1.2",
          note: "TLS 1.0 and 1.1 are retired for Azure SQL Database (Microsoft).",
        },
      };
    },
  },
  {
    id: "app.https_only",
    title: "App Service accepts plain HTTP",
    severity: "high",
    appliesTo: ["microsoft.web/sites"],
    description:
      "HTTPS Only is off, so the app answers HTTP requests without redirecting them to HTTPS.",
    risk: "Session cookies and user data can be intercepted or modified in transit.",
    remediation:
      "Turn on 'HTTPS Only' in the app's Configuration > General settings (Microsoft: HTTP requests are then redirected to HTTPS).",
    sources: [SRC.appHttps, SRC.appConfigRest],
    verifiedOn: VERIFIED,
    evidence: "httpsOnly (site property). false fails, true passes; anything else is unknown.",
    applicability: "Web apps, API apps and function apps.",
    exceptions: "Apps behind a gateway that terminates TLS and forwards only internal traffic.",
    severityRationale:
      "High: user sessions and data cross the internet in clear text by default when HTTP is served.",
    evaluate: booleanRule("httpsOnly", false),
  },
  {
    id: "app.min_tls",
    title: "App Service allows TLS 1.0 or 1.1",
    severity: "medium",
    appliesTo: ["microsoft.web/sites"],
    description:
      "The minimum inbound TLS version of the app (or of its SCM/Kudu site) is 1.0 or 1.1.",
    risk: "Microsoft describes TLS 1.0 and 1.1 as legacy protocols that are no longer considered secure.",
    remediation:
      "Set 'Minimum Inbound TLS Version' (and the SCM site's minimum) to 1.2 or higher in Configuration > General settings after migrating clients.",
    sources: [SRC.appTls, SRC.appConfigRest],
    verifiedOn: VERIFIED,
    evidence:
      "minTlsVersion and scmMinTlsVersion from the app's configuration (GET …/config/web, collected per app; Resource Graph does not return them). 1.0 or 1.1 fails; 1.2 or 1.3 passes. Uncollected or unrecognized values are unknown.",
    applicability: "Web apps, API apps and function apps. The default minimum is TLS 1.2.",
    exceptions: "Clients that cannot use TLS 1.2 (migrate them first).",
    severityRationale: "Medium: weaker protocols are negotiated only by clients that request them.",
    evaluate: (r) => {
      const VERSIONS = ["1.0", "1.1", "1.2", "1.3"] as const;
      const mainValue = p(r, "_cloudledger.webConfig.minTlsVersion");
      const main = oneOf(mainValue, VERSIONS);
      if (!main) return unknownFor(r, "_cloudledger.webConfig", mainValue);
      const scm = oneOf(p(r, "_cloudledger.webConfig.scmMinTlsVersion"), VERSIONS);
      const old = (v: string | null) => v === "1.0" || v === "1.1";
      const evidence = { minTlsVersion: main, ...(scm ? { scmMinTlsVersion: scm } : {}) };
      return old(main) || old(scm) ? { result: "fail", evidence } : { result: "pass", evidence };
    },
  },
  {
    id: "app.ftp_enabled",
    title: "App Service allows unencrypted FTP deployments",
    severity: "medium",
    appliesTo: ["microsoft.web/sites"],
    description: "The FTP state is AllAllowed, so plain FTP is accepted in addition to FTPS.",
    risk: "Deployment credentials and content can be captured in transit.",
    remediation:
      "Set FTP state to 'FTPS only' or, if FTP deployment is not used, 'Disabled' in Configuration > General settings.",
    sources: [SRC.appFtp, SRC.appConfigRest],
    verifiedOn: VERIFIED,
    evidence:
      "ftpsState from the app's configuration (collected per app). AllAllowed fails; FtpsOnly or Disabled passes; uncollected or unrecognized values are unknown.",
    applicability: "Web apps, API apps and function apps.",
    exceptions: "None documented.",
    severityRationale: "Medium: exposure requires a network position during a deployment.",
    evaluate: (r) => {
      const v = p(r, "_cloudledger.webConfig.ftpsState");
      const state = oneOf(v, ["AllAllowed", "FtpsOnly", "Disabled"] as const);
      if (!state) return unknownFor(r, "_cloudledger.webConfig", v);
      return state === "AllAllowed"
        ? { result: "fail", evidence: { ftpsState: state } }
        : { result: "pass", evidence: { ftpsState: state } };
    },
  },
  {
    id: "app.no_managed_identity",
    title: "App Service has no managed identity",
    severity: "informational",
    appliesTo: ["microsoft.web/sites"],
    description: "Azure reports that the app has no system- or user-assigned managed identity.",
    risk: "Not a vulnerability by itself. Apps without a managed identity usually authenticate to other services with stored secrets, which must be rotated and protected.",
    remediation:
      "Where the app calls Azure services that support Microsoft Entra authentication, enable a managed identity and use it instead of stored secrets.",
    sources: [SRC.appIdentity],
    verifiedOn: VERIFIED,
    evidence:
      "identity.type as reported by Azure (None, SystemAssigned, UserAssigned, or both). None fails; an identity passes. An absent identity is unknown (F-07: Resource Graph may omit it).",
    applicability: "Web apps, API apps and function apps.",
    exceptions:
      "Apps that call no other service, or only services without Microsoft Entra support.",
    severityRationale: "Informational: a hygiene improvement, not an exposure.",
    evaluate: (r) => {
      const v = p(r, "identity.type") ?? p(r, "identityType");
      if (typeof v !== "string") return unknownFor(r, "identity.type", v);
      const parts = v.split(",").map((x) => x.trim().toLowerCase());
      const known = ["none", "systemassigned", "userassigned"];
      if (parts.some((x) => !known.includes(x))) return unknownFor(r, "identity.type", v);
      return parts.length === 1 && parts[0] === "none"
        ? { result: "fail", evidence: { identityType: "None" } }
        : { result: "pass", evidence: { identityType: v } };
    },
  },
  {
    id: "keyvault.purge_protection",
    title: "Key Vault purge protection is not enabled",
    severity: "medium",
    appliesTo: ["microsoft.keyvault/vaults"],
    description: "Purge protection is not enabled on the vault.",
    risk: "Deleted keys, secrets and certificates can be purged permanently during the soft-delete retention period, by mistake or by an attacker.",
    remediation:
      "Enable purge protection in the vault's Properties after checking retention needs: it cannot be disabled afterwards.",
    sources: [SRC.kvRest, SRC.kvPolicy],
    verifiedOn: VERIFIED,
    evidence:
      "enablePurgeProtection. true passes; false fails. Absent or null is unknown: Azure does not accept false for this property, so a vault without purge protection may return no value, but an omission cannot be told apart from an incomplete document (F-05, CX-VREM4-02). Anything else is unknown.",
    applicability: "Every key vault (soft delete is a prerequisite).",
    exceptions:
      "Vaults whose contents must be purgeable before the retention period ends (for example short-lived test vaults).",
    severityRationale:
      "Medium: needs a deletion first (by mistake or by a privileged attacker), but the loss is permanent.",
    evaluate: (r) => {
      const v = p(r, "enablePurgeProtection");
      if (v === true) return { result: "pass", evidence: { enablePurgeProtection: true } };
      if (v === false) return { result: "fail", evidence: { enablePurgeProtection: false } };
      return unknownFor(r, "enablePurgeProtection", v);
    },
  },
  {
    id: "keyvault.network_open",
    title: "Key Vault is reachable from all networks",
    severity: "medium",
    appliesTo: ["microsoft.keyvault/vaults"],
    description:
      "Public network access is enabled and the vault firewall's default action is Allow.",
    risk: "The vault endpoint accepts requests from any network. Access still requires authorization, but network restrictions provide defense in depth for high-value secrets.",
    remediation:
      "In the vault's Networking settings allow access from selected networks only, or disable public access and use a private endpoint.",
    sources: [SRC.kvRest],
    verifiedOn: VERIFIED,
    evidence:
      "publicNetworkAccess (enabled, disabled) and networkAcls.defaultAction (Allow, Deny). Disabled passes; enabled with Allow fails; Deny passes whatever the access setting. Access not returned with Allow is unknown (the REST default is not inferred from an omission, CX-VREM4-02). Missing networkAcls or unrecognized values are unknown.",
    applicability: "Every key vault.",
    exceptions:
      "Trusted Microsoft services can bypass the firewall when bypass is AzureServices; vaults that must be reachable from the internet.",
    severityRationale: "Medium: secrets are high value; authorization still applies.",
    evaluate: (r) => {
      const accessValue = p(r, "publicNetworkAccess");
      const access = oneOf(accessValue, ["Enabled", "Disabled"] as const);
      if (access === "Disabled")
        return { result: "pass", evidence: { publicNetworkAccess: access } };
      const notReturned = accessValue === undefined || accessValue === null;
      if (!access && !notReturned) return unknownFor(r, "publicNetworkAccess", accessValue);
      const defValue = p(r, "networkAcls.defaultAction");
      const def = oneOf(defValue, ["Allow", "Deny"] as const);
      if (!def) return unknownFor(r, "networkAcls.defaultAction", defValue);
      // Deny restricts the vault whether public access is enabled or disabled.
      if (def === "Deny")
        return {
          result: "pass",
          evidence: { publicNetworkAccess: access ?? "not returned", defaultAction: def },
        };
      if (!access) return unknownFor(r, "publicNetworkAccess", accessValue);
      return { result: "fail", evidence: { publicNetworkAccess: access, defaultAction: def } };
    },
  },
  {
    id: "nsg.management_ports_open",
    title: "Network security group allows management ports from the internet",
    severity: "critical",
    appliesTo: ["microsoft.network/networksecuritygroups"],
    description:
      "Processing this group's inbound rules in priority order, the first rule matching internet traffic to SSH (22), RDP (3389) or WinRM (5985/5986) over TCP allows it.",
    risk: "Internet-exposed management ports are continuously scanned and brute-forced; RDP exposure in particular is a leading ransomware entry point.",
    remediation:
      "Remove the rule and use Azure Bastion, just-in-time VM access or a VPN; otherwise restrict the source to known IP ranges.",
    sources: [SRC.nsgOverview, SRC.nsgRest],
    verifiedOn: VERIFIED,
    evidence:
      "securityRules (access, direction, priority, protocol, sourceAddressPrefix(es), sourcePortRange(s), destinationAddressPrefix(es), destinationPortRange(s)). Rules are processed by priority and processing stops at the first rule that matches the traffic's five-tuple (Microsoft). Each address family is judged separately (CX-VREM-R-01): * and Any cover IPv4 and IPv6, 0.0.0.0/0 only IPv4, ::/0 only IPv6, and the Internet service tag IPv4 (its IPv6 coverage is not documented, so for IPv6 it neither proves exposure nor blocks: unknown). A source or destination value that is not a documented form (Any/*, an IP address or CIDR block, a service tag name) gives unknown (CX-VREM-R2-01b). An allow from the whole internet of a family fails when its destination and source-port fields were read; with unreadable fields it is unknown (CX-VREM-R2-01c). Sources narrower than the whole internet are not flagged (documented scope, CBD-17d; broader public-source evaluation is a C4 review item). A deny before it blocks it only when it covers that family's whole internet, every destination and every source port; a deny from the whole internet that names destinations or source ports gives unknown. A deny from narrower sources leaves the rest of the internet to later rules (several narrower denies that together cover the internet are still reported, never passed: known limitation CX-VREM-R2-01d). Malformed or missing rule fields are unknown. This is the configuration of this group only: the other group on the subnet or NIC and routing also decide reachability.",
    applicability: "Every network security group. The default rules never allow internet traffic.",
    exceptions:
      "Non-default management ports; sources narrower than the whole internet are not flagged.",
    severityRationale:
      "Critical: directly reachable administrative services are among the most exploited entry points.",
    evaluate: (r) => {
      const raw = p(r, "securityRules");
      if (!Array.isArray(raw)) return unknownFor(r, "securityRules", raw);
      const parsed = raw.map(nsgRule);
      const bad = parsed.findIndex((x) => x === null);
      if (bad >= 0) return unknownFor(r, `securityRules[${bad}]`, raw[bad]);
      const inbound = (parsed as NsgRule[])
        .filter((x) => x.direction === "Inbound" && (x.protocol === "*" || x.protocol === "Tcp"))
        .sort((a, b) => a.priority - b.priority);
      const exposed: string[] = [];
      const undetermined: string[] = [];
      for (const [port, service] of MGMT_PORTS) {
        for (const family of FAMILIES) {
          // A deny that matches internet traffic of this family, but not provably all of it.
          let partialDeny: NsgRule | null = null;
          for (const rule of inbound) {
            if (!rule.ports.some((rg) => portIncludes(rg, port))) continue;
            const src = rule.source[family];
            const dst = rule.destination[family];
            if (src === "none" || dst === "none") continue; // cannot match this family
            if (rule.access === "Deny") {
              if (src === "all" && dst === "all" && rule.allSourcePorts) break; // blocked
              // A deny from only some sources leaves the rest of the internet to later rules;
              // a deny that may cover all of it (undocumented coverage, or naming
              // destinations or source ports) may or may not cover a later allow.
              if (src !== "some") partialDeny ??= rule;
              continue;
            }
            if (src === "maybe") {
              // An allow whose coverage of this family cannot be established (undocumented or
              // unreadable source) proves neither exposure nor its absence.
              undetermined.push(
                `${service} (${port}, ${family}) via ${rule.name} (priority ${rule.priority}): whether source ${rule.sources.join(", ")} includes the whole ${family} internet cannot be established`,
              );
              break;
            }
            // Allows from sources narrower than the whole internet are not flagged.
            if (src !== "all") continue;
            const allow = `${service} (${port}, ${family}) via ${rule.name} (priority ${rule.priority}, source ${rule.sources.join(", ")})`;
            // Whether the earlier, partial deny covers all of this allow's traffic is not
            // established: unknown, never a pass.
            if (partialDeny)
              undetermined.push(
                `${allow}, after ${partialDeny.name} (priority ${partialDeny.priority}), which denies only part of that traffic`,
              );
            else if (!rule.complete)
              undetermined.push(`${allow}: its destination or source ports could not be read`);
            else exposed.push(allow);
            break;
          }
        }
      }
      if (exposed.length) return { result: "fail", evidence: { exposed } };
      if (undetermined.length)
        return {
          result: "unknown",
          evidence: {
            undetermined,
            reason:
              "An earlier deny matches only part of the traffic, or a rule's source, destination or source ports could not be read; whether the port is reachable from the whole internet is not established.",
          },
        };
      return { result: "pass", evidence: { inboundRules: inbound.length } };
    },
  },
  {
    id: "vm.public_ip_exposure",
    title: "Virtual machine has a public IP address on a network interface",
    severity: "low",
    appliesTo: ["microsoft.compute/virtualmachines"],
    description:
      "A public IP address is associated with an IP configuration of one of the VM's network interfaces.",
    risk: "Direct exposure increases the attack surface. This can be intentional; review it together with the network security groups on the NIC and subnet.",
    remediation:
      "Front the workload with a load balancer, application gateway or Bastion where possible and remove the direct public IP.",
    sources: [SRC.nicRest, SRC.vmRest, SRC.argOverview, SRC.vmNetwork],
    verifiedOn: VERIFIED,
    evidence:
      "The VM's network interfaces and their IP configurations' properties.publicIPAddress.id, read in this run from Azure Resource Manager: the VM (Virtual Machines – Get, networkProfile.networkInterfaces) and each NIC it lists (Network Interfaces – Get). Resource Graph is not strongly consistent and omits what the caller may not read, so its documents can prove an association but never its absence (CX-R2-01). Fails on any association: on a NIC IP configuration (even when another field of that configuration is unreadable, CX-R2-03), or from a public IP address whose properties.ipConfiguration.id points at a NIC whose current ARM document was not read. Passes only when the VM and every NIC it lists were read from ARM in this run, each IP configuration is readable (recognized privateIPAllocationMethod) without publicIPAddress, and no public IP address returned in this run points at one of them. An absent publicIPAddress is read as no public IP bound: Azure omits the property when none is bound (Network Interfaces – Get, response examples; owner decision CBD-17d). A public IP address that points at an IP configuration whose current ARM document shows no association is conflicting evidence: unknown, since the reads are separate and not one atomic snapshot. An ARM read that failed or was not made (read budget), a NIC missing from inventory, an unreadable IP configuration or binding, or a NIC or public IP address Azure did not return (CX-R1-01) leaves the check unknown unless an association is proven (CX-R1-02).",
    applicability: "Every virtual machine.",
    exceptions: "Intentionally internet-facing VMs protected by network security groups.",
    severityRationale:
      "Low: association alone does not prove reachable services; it widens exposure.",
    evaluate: (r, ctx) => {
      const byExternal =
        ctx.resourcesByExternalId ??
        new Map([...ctx.resourcesById.values()].map((x) => [x.externalId.toLowerCase(), x]));
      // CX-R2-01: the VM's current Azure Resource Manager documents, read in this run (absent
      // when they were not read). A pass needs them for the VM and every NIC it lists.
      const arm = p(r, "_cloudledger.network");
      const armUnavailable = p(r, "_cloudledger.unavailable.network");
      const armList = getPath(arm, "networkInterfaces");
      const armNics = getPath(arm, "nics");
      const fromArm = Array.isArray(armList);
      // ARM's list of the VM's NICs replaces Resource Graph's, which can be outdated; without
      // it, Resource Graph's list still finds associations but cannot support a pass.
      const refs = fromArm ? armList : p(r, "networkProfile.networkInterfaces");
      if (!Array.isArray(refs) || refs.length === 0)
        return unknownFor(r, "networkProfile.networkInterfaces", refs);
      const publicIps: string[] = [];
      const nicIds: string[] = [];
      /** Lower-cased NIC id → its IP configurations as read from ARM in this run. */
      const armConfigs = new Map<string, unknown[]>();
      // CX-R1-02, CX-R2-03: every document is read before deciding. A proven association fails
      // whatever else is unreadable, in the same document or another; only without one does
      // missing or conflicting evidence leave the check unknown, and only with none does it pass.
      let unsure: RuleOutcome | null = null;
      const missing = (evidence: Record<string, unknown>) => {
        unsure ??= { result: "unknown", evidence };
      };
      const label = (pipId: string) =>
        byExternal.get(pipId.toLowerCase())?.name ?? pipId.split("/").pop()!;
      const readConfigs = (configs: unknown[], nicName: string) => {
        for (const c of configs) {
          const props = getPath(c, "properties");
          // The association first: an unreadable field of the same configuration does not
          // hide it (CX-R2-03).
          const pip = isObject(props) ? getPath(props, "publicIPAddress") : undefined;
          if (pip !== undefined && pip !== null) {
            const pipId = getPath(pip, "id");
            if (typeof pipId === "string") {
              if (!publicIps.includes(label(pipId))) publicIps.push(label(pipId));
            } else missing({ unrecognized: "publicIPAddress", nic: nicName });
          }
          // A returned IP configuration has a recognized private address allocation; anything
          // else (missing, null, unrecognized) is an unreadable configuration (CX-VREM-R-02).
          if (
            !isObject(props) ||
            !oneOf(getPath(props, "privateIPAllocationMethod"), ["Static", "Dynamic"] as const)
          )
            missing({ missing: "ipConfiguration", nic: nicName });
        }
      };
      for (const ref of refs) {
        const id = fromArm ? ref : getPath(ref, "id");
        if (typeof id !== "string") {
          missing(
            unknownFor(r, "networkProfile.networkInterfaces", ref).evidence as Record<
              string,
              unknown
            >,
          );
          continue;
        }
        const key = id.toLowerCase();
        nicIds.push(key);
        const nic = byExternal.get(key);
        const nicName = nic?.name ?? id.split("/").pop()!;
        // Direct lookup: an ARM id contains dots, which getPath would treat as a path.
        const fromArmNic = fromArm && isObject(armNics) ? armNics[key] : undefined;
        const armNicConfigs = getPath(fromArmNic, "ipConfigurations");
        if (Array.isArray(armNicConfigs)) {
          armConfigs.set(key, armNicConfigs);
          if (armNicConfigs.length === 0) missing({ missing: "ipConfigurations", nic: nicName });
          readConfigs(armNicConfigs, nicName);
          continue;
        }
        if (fromArm)
          missing({
            notRead: "network interface (Azure Resource Manager)",
            nic: nicName,
            ...(typeof getPath(fromArmNic, "unavailable") === "string"
              ? { reason: getPath(fromArmNic, "unavailable") }
              : {}),
          });
        // No current ARM document of this NIC: the inventoried one can still prove an
        // association (CX-R1-02), never its absence.
        if (!nic || nic.deletedAt) {
          missing({ missing: "network interface", nic: id });
          continue;
        }
        // CX-R1-01: a NIC Azure did not return in this run is stored evidence, not current.
        if (nic.missingSince) {
          missing({ notReturned: "network interface", nic: nic.name, since: nic.missingSince });
          continue;
        }
        const configs = getPath(nic.properties, "ipConfigurations");
        if (!Array.isArray(configs) || configs.length === 0) {
          missing({ missing: "ipConfigurations", nic: nic.name });
          continue;
        }
        readConfigs(configs, nic.name);
      }
      // The other side of the association (CX-VREM-R-02): a public IP address records the IP
      // configuration it is bound to. Where the NIC's current ARM document was read, that
      // document is the association (Network Interfaces – Get); a returned public IP that points
      // at one of its IP configurations without the NIC showing it is conflicting evidence:
      // unknown, never a pass or a fail (the reads are not one atomic snapshot, CX-R2-01).
      // Otherwise a public IP that points at one of the VM's NICs is an association.
      const conflicts: string[] = [];
      for (const x of ctx.resourcesById.values()) {
        if (x.deletedAt || x.providerType.toLowerCase() !== "microsoft.network/publicipaddresses")
          continue;
        // CX-R1-01: a public IP address Azure did not return in this run (permission filtering,
        // index lag) has no current document, so it could be bound to this VM without either
        // inventoried side showing it. Insufficient evidence for a pass, not proof of exposure;
        // only the NICs' current ARM documents settle it.
        if (x.missingSince) {
          if (!fromArm)
            missing({ notReturned: "publicIpAddress", publicIp: x.name, since: x.missingSince });
          continue;
        }
        const binding = getPath(x.properties, "ipConfiguration");
        if (binding === undefined || binding === null) {
          // CX-VREM-F-03: Azure omits the association of an unassociated address, so a missing
          // association means "not bound" only when the address's own property set was returned
          // (a recognized allocation method and a provisioning state, as cost.unused_public_ip
          // requires). An address without them could be bound to this VM: unknown, not pass.
          const returned =
            oneOf(getPath(x.properties, "publicIPAllocationMethod"), [
              "Static",
              "Dynamic",
            ] as const) !== null && typeof getPath(x.properties, "provisioningState") === "string";
          if (!returned && !fromArm) missing({ missing: "publicIpProperties", publicIp: x.name });
          continue;
        }
        const boundTo = getPath(binding, "id");
        if (typeof boundTo !== "string") {
          if (!fromArm) missing({ unrecognized: "ipConfiguration", publicIp: x.name });
          continue;
        }
        const target = boundTo.toLowerCase();
        const nicId = nicIds.find((n) => target.startsWith(`${n}/ipconfigurations/`));
        if (!nicId) continue;
        const current = armConfigs.get(nicId);
        if (!current) {
          if (!publicIps.includes(x.name)) publicIps.push(x.name);
          continue;
        }
        const config = current.find(
          (c) =>
            typeof getPath(c, "id") === "string" &&
            String(getPath(c, "id")).toLowerCase() === target,
        );
        const shown = getPath(getPath(getPath(config, "properties"), "publicIPAddress"), "id");
        if (typeof shown !== "string" || shown.toLowerCase() !== x.externalId.toLowerCase())
          conflicts.push(x.name);
      }
      if (publicIps.length) return { result: "fail", evidence: { publicIps } };
      if (unsure) return unsure;
      if (!fromArm)
        return {
          result: "unknown",
          evidence: {
            notRead: "Azure Resource Manager network documents",
            ...(typeof armUnavailable === "string" ? { reason: armUnavailable } : {}),
          },
        };
      if (conflicts.length)
        return {
          result: "unknown",
          evidence: {
            conflicting: conflicts,
            reason:
              "Resource Graph shows these public IP addresses bound to the VM's network interfaces, but the interfaces' current Azure Resource Manager documents do not. The reads are separate, so the association may have just changed; neither a pass nor a fail is established.",
          },
        };
      return {
        result: "pass",
        evidence: {
          networkInterfaces: refs.length,
          source: "Azure Resource Manager",
          readAt: getPath(arm, "readAt"),
        },
      };
    },
  },
  {
    id: "vm.no_backup",
    title: "Virtual machine is not protected by Azure Backup",
    severity: "medium",
    appliesTo: ["microsoft.compute/virtualmachines"],
    description:
      "No active Azure Backup protection for this VM was found in the subscriptions this connection can read.",
    risk: "Without backups, ransomware, accidental deletion or disk corruption can cause permanent data loss.",
    remediation:
      "Enable Azure Backup for the VM with a Recovery Services vault in the same region and a policy that matches its recovery objectives.",
    sources: [SRC.backupArg, SRC.backupMatrix],
    verifiedOn: VERIFIED,
    evidence:
      "Azure VM backup items from Resource Graph (RecoveryServicesResources, protectedItems with backupManagementType AzureIaasVM, properties.sourceResourceId and currentProtectionState) across the connection's subscriptions. ProtectionConfigured passes; no item, or only ProtectionStopped/SoftDeleted items, fails; other states or an incomplete query are unknown.",
    applicability: "Every virtual machine.",
    exceptions:
      "VMs protected by another backup product, stateless VMs that are rebuilt from images, or a vault in a subscription this connection cannot read (cross-subscription backup is supported within a tenant).",
    severityRationale: "Medium: data loss is permanent, but it needs a destructive event first.",
    evaluate: (r) => {
      const backup = p(r, "_cloudledger.backup");
      const items = getPath(backup, "items");
      if (!Array.isArray(items)) return unknownFor(r, "_cloudledger.backup", backup);
      const states = items.map((i) => getPath(i, "state"));
      if (states.some((s) => oneOf(s, BACKUP_PROTECTED)))
        return { result: "pass", evidence: { protectionState: "ProtectionConfigured" } };
      if (states.every((s) => oneOf(s, BACKUP_STOPPED)))
        return {
          result: "fail",
          evidence: {
            backupItems: states.length,
            ...(states.length ? { protectionStates: states } : {}),
            searchedSubscriptions: getPath(backup, "subscriptions"),
          },
        };
      return { result: "unknown", evidence: { protectionStates: states } };
    },
  },
  {
    id: "aks.rbac_disabled",
    title: "AKS cluster has Kubernetes RBAC disabled",
    severity: "high",
    appliesTo: ["microsoft.containerservice/managedclusters"],
    description: "Kubernetes role-based access control (enableRBAC) is false.",
    risk: "Without Kubernetes RBAC, Role, ClusterRole and RoleBinding objects cannot limit what authenticated users can do in the cluster.",
    remediation:
      "Run clusters with Kubernetes RBAC enabled. If the cluster cannot be updated to enable it, deploy a new cluster with RBAC (and Microsoft Entra integration) and migrate the workloads.",
    sources: [SRC.aksRest, SRC.aksIdentity],
    verifiedOn: VERIFIED,
    evidence: "enableRBAC. false fails, true passes; anything else is unknown (F-19).",
    applicability: "Every AKS cluster.",
    exceptions: "None documented.",
    severityRationale:
      "High: without RBAC every authenticated identity has broad control over workloads and secrets.",
    evaluate: booleanRule("enableRBAC", false),
  },
  {
    id: "aks.public_api_server",
    title: "AKS API server is public without authorized IP ranges",
    severity: "medium",
    appliesTo: ["microsoft.containerservice/managedclusters"],
    description:
      "The cluster is explicitly not private and no authorized IP ranges restrict its public API server.",
    risk: "The Kubernetes API endpoint accepts connections from any address; authentication still applies.",
    remediation:
      "Configure authorized IP ranges for the API server, or use a private cluster (authorized ranges cannot be used with private clusters).",
    sources: [SRC.aksRanges, SRC.aksPrivate, SRC.aksRest],
    verifiedOn: VERIFIED,
    evidence:
      "apiServerAccessProfile.enablePrivateCluster and authorizedIPRanges. A private cluster passes; a non-empty list of valid ranges passes (0.0.0.0/32 means only the load balancer's outbound IP). enablePrivateCluster false with no ranges fails. A missing private flag without ranges, or malformed ranges, is unknown (F-26).",
    applicability: "Every AKS cluster.",
    exceptions: "Clusters whose API server must be reachable from changing public addresses.",
    severityRationale:
      "Medium: the control plane is exposed to the internet, but requests still need valid credentials.",
    evaluate: (r) => {
      const priv = p(r, "apiServerAccessProfile.enablePrivateCluster");
      const ranges = p(r, "apiServerAccessProfile.authorizedIPRanges");
      if (priv === true) return { result: "pass", evidence: { privateCluster: true } };
      if (Array.isArray(ranges) && ranges.length > 0) {
        if (!ranges.every(validCidr))
          return unknownFor(r, "apiServerAccessProfile.authorizedIPRanges", ranges);
        return { result: "pass", evidence: { authorizedIPRanges: ranges.length } };
      }
      if (ranges !== undefined && ranges !== null && !Array.isArray(ranges))
        return unknownFor(r, "apiServerAccessProfile.authorizedIPRanges", ranges);
      if (priv === false)
        return {
          result: "fail",
          evidence: {
            privateCluster: false,
            authorizedIPRanges: Array.isArray(ranges) ? [] : "not set",
          },
        };
      return unknownFor(r, "apiServerAccessProfile.enablePrivateCluster", priv);
    },
  },
  {
    id: "acr.admin_user",
    title: "Container registry admin user is enabled",
    severity: "medium",
    appliesTo: ["microsoft.containerregistry/registries"],
    description: "The registry's admin account is enabled.",
    risk: "The admin account has full permissions to the registry through shared credentials and is designed for a single user and testing.",
    remediation:
      "Disable the admin user in the registry's Access keys settings and use Microsoft Entra identities, service principals or scoped tokens.",
    sources: [SRC.acrAuth],
    verifiedOn: VERIFIED,
    evidence: "adminUserEnabled. true fails, false passes; anything else is unknown (F-19).",
    applicability: "Every container registry. Disabled by default.",
    exceptions:
      "Services that can only authenticate with the admin credentials (Microsoft: enable it only when necessary).",
    severityRationale:
      "Medium: shared credentials with push rights can poison images, but they still have to leak first.",
    evaluate: booleanRule("adminUserEnabled", true),
  },
  {
    id: "monitoring.no_diagnostics",
    title: "Security audit logging is not configured",
    severity: "low",
    appliesTo: [
      "microsoft.keyvault/vaults",
      "microsoft.sql/servers",
      "microsoft.network/networksecuritygroups",
    ],
    description:
      "Key vaults: no diagnostic setting sends AuditEvent logs to a destination. Network security groups: no diagnostic setting sends the group's event or rule-counter logs. SQL servers: server-level auditing is disabled.",
    risk: "Security investigations lack the resource's audit trail.",
    remediation:
      "Key Vault / NSG: create a diagnostic setting that sends the audit categories (or allLogs) to Log Analytics, a storage account or an event hub. SQL: enable server-level auditing in the server's Auditing settings.",
    sources: [
      SRC.kvLogging,
      SRC.nsgLogging,
      SRC.diagnosticsRest,
      SRC.sqlAuditing,
      SRC.sqlAuditingRest,
    ],
    verifiedOn: VERIFIED,
    evidence:
      "Key Vault / NSG: the resource's diagnostic settings (GET {resource}/providers/Microsoft.Insights/diagnosticSettings, collected per resource): an enabled log category of the type (AuditEvent; NetworkSecurityGroupEvent or NetworkSecurityGroupRuleCounter) or allLogs with a destination passes. Fails only when every setting has a destination resource ID and a log list and none enables such a category; a setting without a readable destination or log list (CX-VREM-R-02), another category group, or a relevant entry whose enabled flag is not a boolean (CX-VREM4-03), or an enabled entry with neither a category nor a category group (CX-VREM-R2-02) is unknown. SQL: auditingSettings/default state Enabled passes, Disabled fails. Uncollected evidence is unknown.",
    applicability:
      "Key vaults, network security groups and SQL logical servers (server-level auditing covers all databases).",
    exceptions:
      "Database-level auditing instead of server-level auditing; logs collected by another tool.",
    severityRationale:
      "Low: missing logs do not expose anything themselves; they limit detection and investigation.",
    evaluate: (r) =>
      r.providerType.toLowerCase() === "microsoft.sql/servers"
        ? sqlAuditingOutcome(r)
        : diagnosticsOutcome(r),
  },
];

export interface Evaluation {
  rule: SecurityRule;
  resource: Resource;
  outcome: RuleOutcome;
}

/**
 * Evaluates every rule on the resources Azure returned. `notReturned` are stored resources of the
 * read subscriptions that Azure did not return in this run (kept, `missingSince` set): they are
 * never evaluated, since their stored document is not current evidence and their findings stay
 * as they are, but rules that look up related resources see them as not returned (CX-R1-01).
 * A resource passed in with `missingSince` set is treated the same way.
 */
export function evaluateResources(
  resources: readonly Resource[],
  relationships: readonly Relationship[],
  notReturned: readonly Resource[] = [],
): Evaluation[] {
  const returned = new Set(resources.map((r) => r.id));
  const all = [...resources, ...notReturned.filter((n) => !returned.has(n.id))];
  const ctx: RuleContext = {
    relationships,
    resourcesById: new Map(all.map((r) => [r.id, r])),
    resourcesByExternalId: new Map(all.map((r) => [r.externalId.toLowerCase(), r])),
  };
  const out: Evaluation[] = [];
  for (const resource of resources) {
    if (resource.deletedAt || resource.missingSince) continue;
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
  /**
   * When the rules were evaluated (epoch ms). Every failing evaluation of that run stamps its
   * finding's last observation with the same instant, which is how an accepted finding is
   * matched to a failure of this snapshot (F-102).
   */
  evaluatedAt: "posture_evaluated_at",
} as const;

export function postureStats(
  evaluations: readonly Pick<Evaluation, "rule" | "outcome">[],
  evaluatedAt?: string,
): Record<string, number> {
  const out: Record<string, number> = {
    ...(evaluatedAt ? { [POSTURE_KEYS.evaluatedAt]: Date.parse(evaluatedAt) } : {}),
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

/** A snapshot's persisted posture totals and the client it belongs to. */
export interface PostureSnapshot {
  clientId: string;
  stats: Record<string, number>;
}

/** A CloudLedger finding currently accepted as risk or marked false positive. */
export interface AcceptedFinding {
  id: string;
  clientId: string;
  severity: Severity;
  lastObservedAt: string;
}

/**
 * Combines persisted posture totals. An accepted (or false-positive) finding counts as passed
 * only against a failure of the same snapshot: same client, and observed failing by that
 * evaluation (its last observation is the snapshot's evaluation instant). Stale, unmatched,
 * duplicate or other-client acceptances change nothing (F-102). Each snapshot is credited at
 * most its own number of failures.
 */
export interface CombinedPosture extends PostureScore {
  /** Accepted / false-positive findings credited as passing (F-102), for provenance. */
  acceptedCounted: number;
}

export function combinePosture(
  snapshots: readonly PostureSnapshot[],
  accepted: readonly AcceptedFinding[] = [],
): CombinedPosture {
  let wAssessed = 0;
  let wFailed = 0;
  let passed = 0;
  let failed = 0;
  let unknownCount = 0;
  let na = 0;
  const credited = new Set<string>();
  for (const { clientId, stats: s } of snapshots) {
    if (!hasPostureStats(s)) continue;
    let snapFailed = s[POSTURE_KEYS.failed] ?? 0;
    let snapWFailed = s[POSTURE_KEYS.weightFailed] ?? 0;
    let snapPassed = s[POSTURE_KEYS.passed] ?? 0;
    const at = s[POSTURE_KEYS.evaluatedAt];
    if (typeof at === "number")
      for (const a of accepted) {
        if (snapFailed === 0) break;
        if (credited.has(a.id) || a.clientId !== clientId || Date.parse(a.lastObservedAt) !== at)
          continue;
        credited.add(a.id);
        snapWFailed = Math.max(0, snapWFailed - SEVERITY_WEIGHT[a.severity]);
        snapFailed--;
        snapPassed++;
      }
    wAssessed += s[POSTURE_KEYS.weightAssessed] ?? 0;
    wFailed += snapWFailed;
    passed += snapPassed;
    failed += snapFailed;
    unknownCount += s[POSTURE_KEYS.unknown] ?? 0;
    na += s[POSTURE_KEYS.notApplicable] ?? 0;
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
    acceptedCounted: credited.size,
  };
}
