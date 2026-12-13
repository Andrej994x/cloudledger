import { describe, expect, it } from "vitest";
import {
  evaluateResources,
  findingDedupeKey,
  reconcileFindings,
  SECURITY_RULES,
  type CheckResult,
} from "@/lib/domain/security-rules";
import type { Resource } from "@/lib/domain/types";
import { resource } from "../factories";

/**
 * B4 rule matrix (F-04, F-05, F-11, F-15, F-19, F-26, F-101, F-104): every rule is exercised
 * with explicit compliant and non-compliant values, missing, null and malformed evidence and,
 * where Microsoft documents it, the meaning of an unset value. Unknown never creates or
 * resolves a finding.
 */

const T = {
  storage: "microsoft.storage/storageaccounts",
  sql: "microsoft.sql/servers",
  site: "microsoft.web/sites",
  vault: "microsoft.keyvault/vaults",
  nsg: "microsoft.network/networksecuritygroups",
  vm: "microsoft.compute/virtualmachines",
  nic: "microsoft.network/networkinterfaces",
  pip: "microsoft.network/publicipaddresses",
  aks: "microsoft.containerservice/managedclusters",
  acr: "microsoft.containerregistry/registries",
} as const;

function run(ruleId: string, r: Resource, extra: Resource[] = []) {
  const e = evaluateResources([r, ...extra], []).find(
    (x) => x.rule.id === ruleId && x.resource.id === r.id,
  );
  if (!e) throw new Error(`${ruleId} did not apply to ${r.providerType}`);
  return e.outcome;
}
const res = (providerType: string, properties: Record<string, unknown>) =>
  resource({ providerType, properties });

/** A storage account document as Azure returns it (primaryEndpoints is always present). */
const account = (p: Record<string, unknown>) =>
  res(T.storage, { primaryEndpoints: { blob: "https://x.blob.core.windows.net/" }, ...p });
const vault = (p: Record<string, unknown>) =>
  res(T.vault, { tenantId: "t", vaultUri: "https://v.vault.azure.net/", ...p });

type Case = [label: string, r: Resource, expected: CheckResult];

const MATRIX: Record<string, Case[]> = {
  "storage.public_blob_access": [
    ["true", account({ allowBlobPublicAccess: true }), "fail"],
    ["false", account({ allowBlobPublicAccess: false }), "pass"],
    ["not set, other account properties present (CX-VREM4-02)", account({}), "unknown"],
    ["null, other account properties present", account({ allowBlobPublicAccess: null }), "unknown"],
    ["missing on an incomplete document", res(T.storage, {}), "unknown"],
    ["null on an incomplete document", res(T.storage, { allowBlobPublicAccess: null }), "unknown"],
    ["string", account({ allowBlobPublicAccess: "false" }), "unknown"],
  ],
  "storage.https_only": [
    ["false", account({ supportsHttpsTrafficOnly: false }), "fail"],
    ["true", account({ supportsHttpsTrafficOnly: true }), "pass"],
    ["missing", account({}), "unknown"],
    ["null", account({ supportsHttpsTrafficOnly: null }), "unknown"],
    ["number", account({ supportsHttpsTrafficOnly: 1 }), "unknown"],
  ],
  "storage.min_tls": [
    ["TLS1_0", account({ minimumTlsVersion: "TLS1_0" }), "fail"],
    ["TLS1_1", account({ minimumTlsVersion: "TLS1_1" }), "fail"],
    ["TLS1_2", account({ minimumTlsVersion: "TLS1_2" }), "pass"],
    ["TLS1_3", account({ minimumTlsVersion: "TLS1_3" }), "pass"],
    ["not set, other account properties present (CX-VREM4-02)", account({}), "unknown"],
    ["null, other account properties present", account({ minimumTlsVersion: null }), "unknown"],
    ["missing on an incomplete document", res(T.storage, {}), "unknown"],
    ["unrecognized", account({ minimumTlsVersion: "TLS9" }), "unknown"],
  ],
  "storage.network_open": [
    [
      "Disabled",
      account({ publicNetworkAccess: "Disabled", networkAcls: { defaultAction: "Allow" } }),
      "pass",
    ],
    [
      "Enabled + Allow",
      account({ publicNetworkAccess: "Enabled", networkAcls: { defaultAction: "Allow" } }),
      "fail",
    ],
    [
      "Enabled + Deny",
      account({ publicNetworkAccess: "Enabled", networkAcls: { defaultAction: "Deny" } }),
      "pass",
    ],
    [
      "SecuredByPerimeter + Allow (F-104)",
      account({
        publicNetworkAccess: "SecuredByPerimeter",
        networkAcls: { defaultAction: "Allow" },
      }),
      "unknown",
    ],
    [
      "SecuredByPerimeter + Deny (F-104)",
      account({
        publicNetworkAccess: "SecuredByPerimeter",
        networkAcls: { defaultAction: "Deny" },
      }),
      "unknown",
    ],
    ["access missing", account({ networkAcls: { defaultAction: "Allow" } }), "unknown"],
    ["default action missing", account({ publicNetworkAccess: "Enabled" }), "unknown"],
    [
      "default action null",
      account({ publicNetworkAccess: "Enabled", networkAcls: { defaultAction: null } }),
      "unknown",
    ],
  ],
  "sql.firewall_open_to_internet": [
    ["whole range", sql("Enabled", [rule("all", "0.0.0.0", "255.255.255.255")]), "fail"],
    ["whole public range", sql("Enabled", [rule("wide", "1.0.0.0", "223.255.255.255")]), "fail"],
    ["Azure services rule only", sql("Enabled", [rule("azure", "0.0.0.0", "0.0.0.0")]), "pass"],
    ["narrow rule", sql("Enabled", [rule("office", "203.0.113.0", "203.0.113.255")]), "pass"],
    ["no rules", sql("Enabled", []), "pass"],
    [
      "public access disabled",
      sql("Disabled", [rule("all", "0.0.0.0", "255.255.255.255")]),
      "pass",
    ],
    ["secured by perimeter", sql("SecuredByPerimeter", []), "unknown"],
    ["rules not collected (F-15)", res(T.sql, { publicNetworkAccess: "Enabled" }), "unknown"],
    [
      "official nested child shape not normalized",
      sql("Enabled", [
        { name: "all", properties: { startIpAddress: "0.0.0.0", endIpAddress: "255.255.255.255" } },
      ]),
      "unknown",
    ],
    ["malformed address", sql("Enabled", [rule("x", "0.0.0", "255.255.255.255")]), "unknown"],
    // CX-R2-03: firewall rules only allow, so one unreadable rule cannot hide another's exposure.
    [
      "open rule after a malformed one (CX-R2-03)",
      sql("Enabled", [rule("x", "0.0.0", "1.1.1.1"), rule("all", "0.0.0.0", "255.255.255.255")]),
      "fail",
    ],
    [
      "open rule before a malformed one (CX-R2-03)",
      sql("Enabled", [
        rule("all", "0.0.0.0", "255.255.255.255"),
        { name: "x", startIpAddress: null, endIpAddress: "1.1.1.1" },
      ]),
      "fail",
    ],
    [
      "narrow rule and a malformed one",
      sql("Enabled", [rule("office", "203.0.113.0", "203.0.113.255"), rule("x", "0.0.0", "1")]),
      "unknown",
    ],
    ["access missing", res(T.sql, { _cloudledger: { sqlFirewall: { rules: [] } } }), "unknown"],
  ],
  "sql.allow_azure_services": [
    [
      "0.0.0.0 rule",
      sql("Enabled", [rule("AllowAllWindowsAzureIps", "0.0.0.0", "0.0.0.0")]),
      "fail",
    ],
    ["no such rule", sql("Enabled", [rule("office", "203.0.113.1", "203.0.113.1")]), "pass"],
    ["public access disabled", sql("Disabled", [rule("azure", "0.0.0.0", "0.0.0.0")]), "pass"],
    ["rules not collected", res(T.sql, { publicNetworkAccess: "Enabled" }), "unknown"],
    [
      "0.0.0.0 rule after a malformed one (CX-R2-03)",
      sql("Enabled", [
        rule("x", "bad", "bad"),
        rule("AllowAllWindowsAzureIps", "0.0.0.0", "0.0.0.0"),
      ]),
      "fail",
    ],
    [
      "no such rule, one malformed",
      sql("Enabled", [rule("office", "203.0.113.1", "203.0.113.1"), rule("x", "bad", "bad")]),
      "unknown",
    ],
  ],
  "sql.min_tls": [
    ["None (F-11: effective minimum 1.2)", res(T.sql, { minimalTlsVersion: "None" }), "pass"],
    ["1.0 (retired)", res(T.sql, { minimalTlsVersion: "1.0" }), "pass"],
    ["1.2", res(T.sql, { minimalTlsVersion: "1.2" }), "pass"],
    ["1.3", res(T.sql, { minimalTlsVersion: "1.3" }), "pass"],
    ["missing", res(T.sql, {}), "unknown"],
    ["null", res(T.sql, { minimalTlsVersion: null }), "unknown"],
    ["unrecognized", res(T.sql, { minimalTlsVersion: "SSL3" }), "unknown"],
  ],
  "app.https_only": [
    ["false", res(T.site, { httpsOnly: false }), "fail"],
    ["true", res(T.site, { httpsOnly: true }), "pass"],
    ["null", res(T.site, { httpsOnly: null }), "unknown"],
    ["missing", res(T.site, {}), "unknown"],
  ],
  "app.min_tls": [
    ["1.0", web({ minTlsVersion: "1.0" }), "fail"],
    ["1.1", web({ minTlsVersion: "1.1" }), "fail"],
    ["1.2", web({ minTlsVersion: "1.2" }), "pass"],
    ["1.2 with SCM 1.0", web({ minTlsVersion: "1.2", scmMinTlsVersion: "1.0" }), "fail"],
    ["1.3 with SCM 1.2", web({ minTlsVersion: "1.3", scmMinTlsVersion: "1.2" }), "pass"],
    [
      "Resource Graph siteConfig only (not collected)",
      res(T.site, { siteConfig: { minTlsVersion: "1.0" } }),
      "unknown",
    ],
    ["collected null", web({ minTlsVersion: null }), "unknown"],
    ["unrecognized", web({ minTlsVersion: "TLS1_2" }), "unknown"],
  ],
  "app.ftp_enabled": [
    ["AllAllowed", web({ ftpsState: "AllAllowed" }), "fail"],
    ["FtpsOnly", web({ ftpsState: "FtpsOnly" }), "pass"],
    ["Disabled", web({ ftpsState: "Disabled" }), "pass"],
    ["not collected", res(T.site, {}), "unknown"],
    ["unrecognized", web({ ftpsState: "Sometimes" }), "unknown"],
  ],
  "app.no_managed_identity": [
    ["None", res(T.site, { identity: { type: "None" } }), "fail"],
    ["SystemAssigned", res(T.site, { identity: { type: "SystemAssigned" } }), "pass"],
    ["both", res(T.site, { identity: { type: "SystemAssigned, UserAssigned" } }), "pass"],
    ["missing (F-07)", res(T.site, {}), "unknown"],
    ["unrecognized", res(T.site, { identity: { type: "Magic" } }), "unknown"],
  ],
  "keyvault.purge_protection": [
    ["true", vault({ enablePurgeProtection: true }), "pass"],
    ["false", vault({ enablePurgeProtection: false }), "fail"],
    [
      "not set, other vault properties present (CX-VREM4-02)",
      vault({ enableSoftDelete: true }),
      "unknown",
    ],
    ["null, other vault properties present", vault({ enablePurgeProtection: null }), "unknown"],
    [
      "missing on an incomplete document (F-05)",
      res(T.vault, { enableSoftDelete: true }),
      "unknown",
    ],
    [
      "null on an incomplete document (F-05)",
      res(T.vault, { enablePurgeProtection: null }),
      "unknown",
    ],
    ["string", vault({ enablePurgeProtection: "true" }), "unknown"],
  ],
  "keyvault.network_open": [
    [
      "disabled",
      vault({ publicNetworkAccess: "Disabled", networkAcls: { defaultAction: "Allow" } }),
      "pass",
    ],
    [
      "enabled + Allow",
      vault({ publicNetworkAccess: "Enabled", networkAcls: { defaultAction: "Allow" } }),
      "fail",
    ],
    [
      "enabled + Deny",
      vault({ publicNetworkAccess: "Enabled", networkAcls: { defaultAction: "Deny" } }),
      "pass",
    ],
    [
      "access not returned + Allow (CX-VREM4-02)",
      vault({ networkAcls: { defaultAction: "Allow" } }),
      "unknown",
    ],
    [
      "access not returned + Deny (restricted either way)",
      vault({ networkAcls: { defaultAction: "Deny" } }),
      "pass",
    ],
    ["no network ACLs", vault({ publicNetworkAccess: "Enabled" }), "unknown"],
    [
      "access not set on an incomplete document",
      res(T.vault, { networkAcls: { defaultAction: "Allow" } }),
      "unknown",
    ],
    [
      "unrecognized access",
      vault({ publicNetworkAccess: "Sometimes", networkAcls: { defaultAction: "Allow" } }),
      "unknown",
    ],
  ],
  "nsg.management_ports_open": [
    [
      "SSH from *",
      nsg([nsgRule("ssh", 100, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" })]),
      "fail",
    ],
    [
      "plural source prefixes (F-04)",
      nsg([
        nsgRule("ssh", 100, "Allow", {
          sourceAddressPrefixes: ["0.0.0.0/0"],
          destinationPortRange: "22",
        }),
      ]),
      "fail",
    ],
    [
      "plural destination ranges",
      nsg([
        nsgRule("rdp", 100, "Allow", {
          sourceAddressPrefix: "Internet",
          destinationPortRanges: ["80", "3389"],
        }),
      ]),
      "fail",
    ],
    [
      "port range",
      nsg([
        nsgRule("range", 100, "Allow", {
          sourceAddressPrefix: "Internet",
          destinationPortRange: "20-25",
        }),
      ]),
      "fail",
    ],
    [
      "IPv6 any",
      nsg([
        nsgRule("v6", 100, "Allow", { sourceAddressPrefix: "::/0", destinationPortRange: "22" }),
      ]),
      "fail",
    ],
    [
      "WinRM",
      nsg([
        nsgRule("winrm", 100, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "5986" }),
      ]),
      "fail",
    ],
    [
      "deny with a lower priority number first",
      nsg([
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
        nsgRule("deny", 100, "Deny", { sourceAddressPrefix: "*", destinationPortRange: "*" }),
      ]),
      "pass",
    ],
    [
      "deny with a higher priority number does not block",
      nsg([
        nsgRule("allow", 100, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
        nsgRule("deny", 200, "Deny", { sourceAddressPrefix: "*", destinationPortRange: "*" }),
      ]),
      "fail",
    ],
    [
      "narrow deny first does not block the internet",
      nsg([
        nsgRule("deny-one", 100, "Deny", {
          sourceAddressPrefix: "198.51.100.7",
          destinationPortRange: "22",
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "fail",
    ],
    [
      "UDP deny does not block TCP",
      nsg([
        nsgRule("deny-udp", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "3389",
          protocol: "Udp",
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "3389" }),
      ]),
      "fail",
    ],
    [
      "deny for one destination does not shadow an allow to another (CX-VREM4-01)",
      nsg([
        nsgRule("deny-one-host", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: "10.0.0.4",
        }),
        nsgRule("allow-other-host", 200, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: "10.0.0.5",
        }),
      ]),
      "unknown",
    ],
    [
      "IPv4-only destination deny leaves IPv6 traffic exposed (CX-VREM-R-01)",
      nsg([
        nsgRule("deny-hosts", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: undefined,
          destinationAddressPrefixes: ["10.0.0.4", "10.0.0.6"],
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "fail",
    ],
    [
      "deny for some source ports does not shadow the allow (CX-VREM4-01)",
      nsg([
        nsgRule("deny-sport", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          sourcePortRange: "1024-2048",
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "unknown",
    ],
    [
      "deny without a destination is not a full deny",
      nsg([
        nsgRule("deny", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: undefined,
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "unknown",
    ],
    [
      "deny for every destination and source port (0-65535) blocks",
      nsg([
        nsgRule("deny", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          sourcePortRange: "0-65535",
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "pass",
    ],
    [
      "IPv4-only deny does not block an IPv6 allow (CX-VREM-R-01)",
      nsg([
        nsgRule("deny-v4", 100, "Deny", {
          sourceAddressPrefix: "0.0.0.0/0",
          destinationPortRange: "22",
        }),
        nsgRule("allow-v6", 200, "Allow", {
          sourceAddressPrefix: "::/0",
          destinationPortRange: "22",
        }),
      ]),
      "fail",
    ],
    [
      "IPv6-only deny does not block an IPv4 allow",
      nsg([
        nsgRule("deny-v6", 100, "Deny", {
          sourceAddressPrefix: "::/0",
          destinationPortRange: "22",
        }),
        nsgRule("allow-v4", 200, "Allow", {
          sourceAddressPrefix: "0.0.0.0/0",
          destinationPortRange: "22",
        }),
      ]),
      "fail",
    ],
    [
      "IPv4-only destination deny does not block an IPv6 allow",
      nsg([
        nsgRule("deny-v4-dst", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: "0.0.0.0/0",
        }),
        nsgRule("allow-v6", 200, "Allow", {
          sourceAddressPrefix: "::/0",
          destinationPortRange: "22",
        }),
      ]),
      "fail",
    ],
    [
      "a deny for both families blocks allows for both",
      nsg([
        nsgRule("deny-v4", 100, "Deny", {
          sourceAddressPrefix: "0.0.0.0/0",
          destinationPortRange: "22",
        }),
        nsgRule("deny-v6", 110, "Deny", {
          sourceAddressPrefix: "::/0",
          destinationPortRange: "22",
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "pass",
    ],
    [
      "an Internet-tag deny is not proven to block IPv6 (coverage undocumented)",
      nsg([
        nsgRule("deny-internet", 100, "Deny", {
          sourceAddressPrefix: "Internet",
          destinationPortRange: "22",
        }),
        nsgRule("allow-v6", 200, "Allow", {
          sourceAddressPrefix: "::/0",
          destinationPortRange: "22",
        }),
      ]),
      "unknown",
    ],
    [
      "an Internet-tag deny blocks an IPv4 allow",
      nsg([
        nsgRule("deny-internet", 100, "Deny", {
          sourceAddressPrefix: "Internet",
          destinationPortRange: "22",
        }),
        nsgRule("allow-v4", 200, "Allow", {
          sourceAddressPrefix: "0.0.0.0/0",
          destinationPortRange: "22",
        }),
      ]),
      "pass",
    ],
    [
      "a deny to an application security group is not a full deny",
      nsg([
        nsgRule("deny-asg", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: undefined,
          destinationApplicationSecurityGroups: [{ id: "asg" }],
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "unknown",
    ],
    [
      "a deny with a malformed source-port list is not a full deny",
      nsg([
        nsgRule("deny", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          sourcePortRange: undefined,
          sourcePortRanges: "1-2",
        }),
        nsgRule("allow", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "unknown",
    ],
    [
      "an allow from an unreadable source is unknown, never pass (CX-VREM-R2-01b)",
      nsg([
        nsgRule("odd", 100, "Allow", {
          sourceAddressPrefix: "not a prefix!",
          destinationPortRange: "22",
        }),
      ]),
      "unknown",
    ],
    [
      "an allow from a malformed IPv4 block is unknown",
      nsg([
        nsgRule("odd", 100, "Allow", {
          sourceAddressPrefix: "10.0.0.0/33",
          destinationPortRange: "22",
        }),
      ]),
      "unknown",
    ],
    [
      "an allow from an unreadable source among others is unknown",
      nsg([
        nsgRule("odd", 100, "Allow", {
          sourceAddressPrefix: undefined,
          sourceAddressPrefixes: ["10.0.0.0/8", "???"],
          destinationPortRange: "22",
        }),
      ]),
      "unknown",
    ],
    [
      "an allow from a service tag other than Internet keeps the documented scope (pass)",
      nsg([
        nsgRule("vnet", 100, "Allow", {
          sourceAddressPrefix: "VirtualNetwork",
          destinationPortRange: "22",
        }),
      ]),
      "pass",
    ],
    [
      "an allow from a narrow public range keeps the documented scope (pass; C4 review item)",
      nsg([
        nsgRule("narrow", 100, "Allow", {
          sourceAddressPrefix: "203.0.113.0/24",
          destinationPortRange: "22",
        }),
      ]),
      "pass",
    ],
    [
      "an internet-wide allow with an unreadable destination is unknown, not fail (CX-VREM-R2-01c)",
      nsg([
        nsgRule("wide", 100, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: undefined,
        }),
      ]),
      "unknown",
    ],
    [
      "an internet-wide allow with malformed source ports is unknown",
      nsg([
        nsgRule("wide", 100, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          sourcePortRange: "x-y",
        }),
      ]),
      "unknown",
    ],
    [
      "an internet-wide allow to an application security group fails",
      nsg([
        nsgRule("wide", 100, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: undefined,
          destinationApplicationSecurityGroups: [{ id: "asg" }],
        }),
      ]),
      "fail",
    ],
    [
      "an unreadable deny before an internet-wide allow is unknown",
      nsg([
        nsgRule("odd-deny", 100, "Deny", {
          sourceAddressPrefix: "???",
          destinationPortRange: "22",
        }),
        nsgRule("wide", 200, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "22" }),
      ]),
      "unknown",
    ],
    [
      "a narrow deny without a later allow passes",
      nsg([
        nsgRule("deny-one-host", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: "10.0.0.4",
        }),
      ]),
      "pass",
    ],
    [
      "an exposed port fails even when another port is undetermined",
      nsg([
        nsgRule("deny-one-host", 100, "Deny", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          destinationAddressPrefix: "10.0.0.4",
        }),
        nsgRule("allow-ssh", 200, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
        }),
        nsgRule("allow-rdp", 300, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "3389",
        }),
      ]),
      "fail",
    ],
    [
      "UDP-only allow",
      nsg([
        nsgRule("udp", 100, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "3389",
          protocol: "Udp",
        }),
      ]),
      "pass",
    ],
    [
      "internal source",
      nsg([
        nsgRule("internal", 100, "Allow", {
          sourceAddressPrefix: "10.0.0.0/8",
          destinationPortRange: "22",
        }),
      ]),
      "pass",
    ],
    [
      "application security group source",
      nsg([
        nsgRule("asg", 100, "Allow", {
          sourceApplicationSecurityGroups: [{ id: "asg" }],
          destinationPortRange: "22",
        }),
      ]),
      "pass",
    ],
    [
      "outbound",
      nsg([
        nsgRule("out", 100, "Allow", {
          sourceAddressPrefix: "*",
          destinationPortRange: "22",
          direction: "Outbound",
        }),
      ]),
      "pass",
    ],
    ["no rules", nsg([]), "pass"],
    ["rules missing", res(T.nsg, {}), "unknown"],
    ["rules null", res(T.nsg, { securityRules: null }), "unknown"],
    [
      "rule without priority",
      nsg([
        {
          name: "x",
          properties: {
            access: "Allow",
            direction: "Inbound",
            protocol: "Tcp",
            sourceAddressPrefix: "*",
            destinationPortRange: "22",
          },
        },
      ]),
      "unknown",
    ],
    [
      "rule without access",
      nsg([
        {
          name: "x",
          properties: {
            direction: "Inbound",
            priority: 100,
            protocol: "Tcp",
            sourceAddressPrefix: "*",
            destinationPortRange: "22",
          },
        },
      ]),
      "unknown",
    ],
    [
      "rule with null sources",
      nsg([nsgRule("x", 100, "Allow", { destinationPortRange: "22" })]),
      "unknown",
    ],
    [
      "malformed port",
      nsg([nsgRule("x", 100, "Allow", { sourceAddressPrefix: "*", destinationPortRange: "ssh" })]),
      "unknown",
    ],
  ],
  "aks.rbac_disabled": [
    ["false", res(T.aks, { enableRBAC: false }), "fail"],
    ["true", res(T.aks, { enableRBAC: true }), "pass"],
    ["null (F-19)", res(T.aks, { enableRBAC: null }), "unknown"],
    ["missing", res(T.aks, {}), "unknown"],
  ],
  "aks.public_api_server": [
    ["private", res(T.aks, { apiServerAccessProfile: { enablePrivateCluster: true } }), "pass"],
    [
      "public with ranges",
      res(T.aks, {
        apiServerAccessProfile: {
          enablePrivateCluster: false,
          authorizedIPRanges: ["203.0.113.0/24"],
        },
      }),
      "pass",
    ],
    [
      "load balancer only (0.0.0.0/32)",
      res(T.aks, {
        apiServerAccessProfile: { enablePrivateCluster: false, authorizedIPRanges: ["0.0.0.0/32"] },
      }),
      "pass",
    ],
    [
      "public with empty ranges",
      res(T.aks, {
        apiServerAccessProfile: { enablePrivateCluster: false, authorizedIPRanges: [] },
      }),
      "fail",
    ],
    [
      "public without ranges",
      res(T.aks, { apiServerAccessProfile: { enablePrivateCluster: false } }),
      "fail",
    ],
    [
      "private flag missing, empty ranges (F-26)",
      res(T.aks, { apiServerAccessProfile: { authorizedIPRanges: [] } }),
      "unknown",
    ],
    [
      "private flag null (F-26)",
      res(T.aks, { apiServerAccessProfile: { enablePrivateCluster: null } }),
      "unknown",
    ],
    ["profile missing", res(T.aks, {}), "unknown"],
    [
      "malformed ranges",
      res(T.aks, {
        apiServerAccessProfile: { enablePrivateCluster: false, authorizedIPRanges: ["everywhere"] },
      }),
      "unknown",
    ],
  ],
  "acr.admin_user": [
    ["true", res(T.acr, { adminUserEnabled: true }), "fail"],
    ["false", res(T.acr, { adminUserEnabled: false }), "pass"],
    ["null (F-19)", res(T.acr, { adminUserEnabled: null }), "unknown"],
    ["missing", res(T.acr, {}), "unknown"],
  ],
  "vm.no_backup": [
    [
      "configured",
      vmWith({ backup: { subscriptions: 1, items: [{ state: "ProtectionConfigured" }] } }),
      "pass",
    ],
    ["no item", vmWith({ backup: { subscriptions: 2, items: [] } }), "fail"],
    [
      "stopped",
      vmWith({ backup: { subscriptions: 1, items: [{ state: "ProtectionStopped" }] } }),
      "fail",
    ],
    [
      "error state",
      vmWith({ backup: { subscriptions: 1, items: [{ state: "ProtectionError" }] } }),
      "unknown",
    ],
    ["not collected (F-15)", vmWith({}), "unknown"],
    [
      "collection failed",
      vmWith({ unavailable: { backup: "Backup items could not be read (HTTP 403)." } }),
      "unknown",
    ],
  ],
  "monitoring.no_diagnostics": [
    [
      "vault with AuditEvent",
      diag(T.vault, [setting([{ category: "AuditEvent", enabled: true }])]),
      "pass",
    ],
    [
      "vault with allLogs",
      diag(T.vault, [setting([{ categoryGroup: "allLogs", enabled: true }])]),
      "pass",
    ],
    [
      "vault with disabled AuditEvent",
      diag(T.vault, [setting([{ category: "AuditEvent", enabled: false }])]),
      "fail",
    ],
    [
      "vault with no readable destination (CX-VREM-R-02)",
      diag(T.vault, [setting([{ category: "AuditEvent", enabled: true }], null)]),
      "unknown",
    ],
    [
      "no readable destination and an unreadable flag (CX-VREM-R-02)",
      diag(T.vault, [setting([{ category: "AuditEvent", enabled: null }], null)]),
      "unknown",
    ],
    [
      "an enabled entry with neither category nor group (CX-VREM-R2-02)",
      diag(T.vault, [setting([{ enabled: true }])]),
      "unknown",
    ],
    [
      "an enabled entry without category next to a wanted one that is enabled",
      diag(T.vault, [setting([{ enabled: true }, { category: "AuditEvent", enabled: true }])]),
      "pass",
    ],
    [
      "a disabled entry without category does not block a definite fail",
      diag(T.vault, [setting([{ enabled: false }, { category: "AuditEvent", enabled: false }])]),
      "fail",
    ],
    [
      "logs not returned (CX-VREM-R-02)",
      diag(T.vault, [{ name: "to-workspace", destination: true, logs: null }]),
      "unknown",
    ],
    [
      "an unreadable setting next to a complete non-compliant one",
      diag(T.vault, [
        { name: "partial", destination: null, logs: null },
        setting([{ category: "AuditEvent", enabled: false }]),
      ]),
      "unknown",
    ],
    [
      "an unreadable setting next to a compliant one",
      diag(T.vault, [
        { name: "partial", destination: null, logs: null },
        setting([{ category: "AuditEvent", enabled: true }]),
      ]),
      "pass",
    ],
    ["vault with no setting", diag(T.vault, []), "fail"],
    [
      "vault with AuditEvent whose enabled flag is null (CX-VREM4-03)",
      diag(T.vault, [setting([{ category: "AuditEvent", enabled: null }])]),
      "unknown",
    ],
    [
      "vault with allLogs whose enabled flag is malformed",
      diag(T.vault, [setting([{ categoryGroup: "allLogs", enabled: "true" }])]),
      "unknown",
    ],
    [
      "an unrelated category with an unreadable flag does not block a fail",
      diag(T.vault, [setting([{ category: "SomethingElse", enabled: null }])]),
      "fail",
    ],
    [
      "an enabled AuditEvent passes despite another unreadable flag",
      diag(T.vault, [
        setting([
          { category: "AzurePolicyEvaluationDetails", enabled: null },
          { category: "AuditEvent", enabled: true },
        ]),
      ]),
      "pass",
    ],
    [
      "vault with an unverified category group",
      diag(T.vault, [setting([{ categoryGroup: "audit", enabled: true }])]),
      "unknown",
    ],
    [
      "NSG with event logs",
      diag(T.nsg, [setting([{ category: "NetworkSecurityGroupEvent", enabled: true }])]),
      "pass",
    ],
    ["NSG with only metrics", diag(T.nsg, [setting([])]), "fail"],
    ["not collected", res(T.vault, {}), "unknown"],
    [
      "legacy count is not evidence",
      res(T.vault, { _cloudledger: { diagnosticSettingsCount: 3 } }),
      "unknown",
    ],
    [
      "SQL auditing enabled",
      res(T.sql, { _cloudledger: { sqlAuditing: { state: "Enabled" } } }),
      "pass",
    ],
    [
      "SQL auditing disabled",
      res(T.sql, { _cloudledger: { sqlAuditing: { state: "Disabled" } } }),
      "fail",
    ],
    ["SQL auditing not collected", res(T.sql, {}), "unknown"],
  ],
};

function rule(name: string, start: string, end: string) {
  return { name, startIpAddress: start, endIpAddress: end };
}
function sql(access: string, rules: unknown[]) {
  return res(T.sql, { publicNetworkAccess: access, _cloudledger: { sqlFirewall: { rules } } });
}
function web(config: Record<string, unknown>) {
  return res(T.site, { _cloudledger: { webConfig: config } });
}
function nsg(rules: unknown[]) {
  return res(T.nsg, { securityRules: rules });
}
function nsgRule(
  name: string,
  priority: number,
  access: string,
  p: Record<string, unknown> & { protocol?: string; direction?: string },
) {
  return {
    name,
    properties: {
      access,
      direction: "Inbound",
      priority,
      protocol: "Tcp",
      sourcePortRange: "*",
      destinationAddressPrefix: "*",
      ...p,
    },
  };
}
function vmWith(evidence: Record<string, unknown>) {
  return res(T.vm, { _cloudledger: evidence });
}
function setting(logs: Record<string, unknown>[], destination: boolean | null = true) {
  return { name: "to-workspace", destination, logs };
}
function diag(type: string, settings: unknown[]) {
  return res(type, { _cloudledger: { diagnosticSettings: settings } });
}

describe("security rule matrix", () => {
  for (const [ruleId, cases] of Object.entries(MATRIX))
    describe(ruleId, () => {
      for (const [label, r, expected] of cases)
        it(`${label} → ${expected}`, () => expect(run(ruleId, r).result).toBe(expected));
    });

  it("covers every rule", () => {
    expect(Object.keys(MATRIX).concat("vm.public_ip_exposure").sort()).toEqual(
      SECURITY_RULES.map((r) => r.id).sort(),
    );
  });

  it("never states a value it did not read", () => {
    const vaultOut = run("keyvault.purge_protection", vault({}));
    expect(vaultOut.result).toBe("unknown");
    expect(vaultOut.evidence).toEqual({ missing: "enablePurgeProtection" });
    const aks = run(
      "aks.public_api_server",
      res(T.aks, { apiServerAccessProfile: { authorizedIPRanges: [] } }),
    );
    expect(aks.evidence).not.toHaveProperty("privateCluster");
    const sqlTls = run("sql.min_tls", res(T.sql, { minimalTlsVersion: "None" }));
    expect(sqlTls.evidence).toMatchObject({ minimalTlsVersion: "None", effectiveMinimum: "1.2" });
  });

  it("names the evidence that could not be collected", () => {
    const out = run(
      "app.min_tls",
      res(T.site, {
        _cloudledger: {
          unavailable: { webConfig: "App configuration could not be read (HTTP 403)." },
        },
      }),
    );
    expect(out).toEqual({
      result: "unknown",
      evidence: {
        missing: "_cloudledger.webConfig",
        reason: "App configuration could not be read (HTTP 403).",
      },
    });
  });
});

describe("VM public IP evidence (F-101)", () => {
  const SUB = "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg/providers";
  const nicId = `${SUB}/Microsoft.Network/networkInterfaces/nic1`;
  const pipId = `${SUB}/Microsoft.Network/publicIPAddresses/pip1`;
  const vm = (refs: unknown) =>
    resource({
      providerType: T.vm,
      properties: refs === undefined ? {} : { networkProfile: { networkInterfaces: refs } },
    });
  const nic = (configs: unknown) =>
    resource({
      providerType: T.nic,
      externalId: nicId,
      name: "nic1",
      properties: { ipConfigurations: configs },
    });
  const pip = resource({ providerType: T.pip, externalId: pipId, name: "pip1" });
  const config = (p: Record<string, unknown>) => ({
    name: "ipconfig1",
    properties: { privateIPAllocationMethod: "Dynamic", ...p },
  });
  const outcome = (v: Resource, extra: Resource[]) => run("vm.public_ip_exposure", v, extra).result;
  // CX-R2-01: the VM's and its NICs' current Azure Resource Manager documents, as the evidence
  // collector attaches them. `configs` per NIC id; ARM configurations carry their ids.
  const READ_AT = "2026-12-13T10:00:00.000Z";
  const armConfig = (p: Record<string, unknown>, name = "ipconfig1", nic = nicId) => ({
    id: `${nic}/ipConfigurations/${name}`,
    ...config(p),
  });
  const armVm = (nics: Record<string, unknown>, list: unknown = Object.keys(nics)) =>
    resource({
      providerType: T.vm,
      properties: {
        networkProfile: { networkInterfaces: [{ id: nicId }] },
        _cloudledger: {
          network: {
            readAt: READ_AT,
            networkInterfaces: list,
            nics: Object.fromEntries(Object.entries(nics).map(([k, v]) => [k.toLowerCase(), v])),
          },
        },
      },
    });
  const armOne = (configs: unknown) => armVm({ [nicId]: { ipConfigurations: configs } });

  it("fails on an associated public IP", () =>
    expect(
      outcome(vm([{ id: nicId }]), [nic([config({ publicIPAddress: { id: pipId } })]), pip]),
    ).toBe("fail"));
  it("passes only on complete configurations without one, read from ARM (CX-R2-01)", () => {
    expect(outcome(armOne([armConfig({})]), [nic([config({})])])).toBe("pass");
    // Resource Graph documents alone can prove an association, never its absence.
    expect(run("vm.public_ip_exposure", vm([{ id: nicId }]), [nic([config({})])])).toEqual({
      result: "unknown",
      evidence: { notRead: "Azure Resource Manager network documents" },
    });
  });
  it("is unknown when the NIC's IP configurations are null (was a pass)", () =>
    expect(outcome(vm([{ id: nicId }]), [nic(null)])).toBe("unknown"));
  it("is unknown when an IP configuration has no properties", () =>
    expect(outcome(vm([{ id: nicId }]), [nic([{ name: "ipconfig1" }])])).toBe("unknown"));
  it("is unknown when the NIC is not in inventory (was not applicable)", () =>
    expect(outcome(vm([{ id: nicId }]), [])).toBe("unknown"));
  it("is unknown without the VM's network profile", () => {
    expect(outcome(vm(undefined), [nic([config({})])])).toBe("unknown");
    expect(outcome(vm([]), [nic([config({})])])).toBe("unknown");
  });
  it("is unknown when the allocation method is null or unrecognized (CX-VREM-R-02)", () => {
    expect(outcome(vm([{ id: nicId }]), [nic([config({ privateIPAllocationMethod: null })])])).toBe(
      "unknown",
    );
    expect(outcome(vm([{ id: nicId }]), [nic([config({ privateIPAllocationMethod: "x" })])])).toBe(
      "unknown",
    );
  });
  it("fails when a public IP points at the NIC although the NIC omits it (CX-VREM-R-02)", () => {
    const bound = resource({
      providerType: T.pip,
      externalId: pipId,
      name: "pip-bound",
      properties: { ipConfiguration: { id: `${nicId}/ipConfigurations/ipconfig1` } },
    });
    expect(outcome(vm([{ id: nicId }]), [nic([config({})]), bound])).toBe("fail");
  });
  it("passes when a public IP points at another NIC", () => {
    const other = resource({
      providerType: T.pip,
      externalId: pipId,
      name: "pip-other",
      properties: { ipConfiguration: { id: `${nicId}-2/ipConfigurations/ipconfig1` } },
    });
    expect(outcome(armOne([armConfig({})]), [nic([config({})]), other])).toBe("pass");
    expect(outcome(vm([{ id: nicId }]), [nic([config({})]), other])).toBe("unknown");
  });
  it("is unknown when a public IP binding is unreadable", () => {
    const odd = resource({
      providerType: T.pip,
      externalId: pipId,
      name: "pip-odd",
      properties: { ipConfiguration: { name: "x" } },
    });
    expect(outcome(vm([{ id: nicId }]), [nic([config({})]), odd])).toBe("unknown");
  });
  // CX-VREM-F-03: an address whose own property set was not returned may be bound to this VM.
  const returnedPip = (name: string, extra: Record<string, unknown> = {}) =>
    resource({
      providerType: T.pip,
      externalId: `${pipId}-${name}`,
      name,
      properties: { publicIPAllocationMethod: "Static", provisioningState: "Succeeded", ...extra },
    });
  it("is unknown, not pass, when a public IP's properties were not returned (CX-VREM-F-03)", () => {
    const r = run("vm.public_ip_exposure", vm([{ id: nicId }]), [nic([config({})]), pip]);
    expect(r.result).toBe("unknown");
    expect(r.evidence).toMatchObject({ missing: "publicIpProperties", publicIp: "pip1" });
  });
  it("is unknown when a public IP has an allocation method but no provisioning state (CX-VREM-F-03)", () => {
    const partial = resource({
      providerType: T.pip,
      externalId: pipId,
      name: "pip-partial",
      properties: { publicIPAllocationMethod: "Dynamic" },
    });
    expect(outcome(vm([{ id: nicId }]), [nic([config({})]), partial])).toBe("unknown");
  });
  it("is unknown when a public IP's allocation method is unrecognized (CX-VREM-F-03)", () =>
    expect(
      outcome(vm([{ id: nicId }]), [
        nic([config({})]),
        returnedPip("odd", { publicIPAllocationMethod: "Other" }),
      ]),
    ).toBe("unknown"));
  it("passes when every unassociated public IP's own properties were returned (CX-VREM-F-03)", () =>
    expect(outcome(armOne([armConfig({})]), [nic([config({})]), returnedPip("free")])).toBe(
      "pass",
    ));
  it("with the NICs' current ARM documents, an unassociated public IP without returned properties does not block a pass (CX-R2-01)", () =>
    expect(outcome(armOne([armConfig({})]), [nic([config({})]), pip])).toBe("pass"));
  it("still fails on a proven association when another public IP is unreadable (CX-VREM-F-03)", () =>
    expect(
      outcome(vm([{ id: nicId }]), [
        nic([config({ publicIPAddress: { id: `${pipId}-bound` } })]),
        returnedPip("bound"),
        pip,
      ]),
    ).toBe("fail"));
  it("is unknown for a malformed public IP reference", () =>
    expect(outcome(vm([{ id: nicId }]), [nic([config({ publicIPAddress: { name: "x" } })])])).toBe(
      "unknown",
    ));
  // CX-R1-02: a proven association is never downgraded to unknown by other unreadable evidence,
  // whatever order the documents come in.
  describe("proven association wins over unreadable evidence (CX-R1-02)", () => {
    const bound = (name = "pip-bound") =>
      returnedPip(name, { ipConfiguration: { id: `${nicId}/ipConfigurations/ipconfig1` } });
    const malformedBinding = returnedPip("pip-odd", { ipConfiguration: { name: "x" } });
    it("NIC-side association with a malformed public IP binding fails", () => {
      for (const order of [
        [nic([config({ publicIPAddress: { id: `${pipId}-bound` } })]), malformedBinding],
        [malformedBinding, nic([config({ publicIPAddress: { id: `${pipId}-bound` } })])],
      ])
        expect(outcome(vm([{ id: nicId }]), order)).toBe("fail");
    });
    it("IP-side association with a malformed binding on another IP fails, in either order", () => {
      expect(outcome(vm([{ id: nicId }]), [nic([config({})]), bound(), malformedBinding])).toBe(
        "fail",
      );
      expect(outcome(vm([{ id: nicId }]), [nic([config({})]), malformedBinding, bound()])).toBe(
        "fail",
      );
    });
    it("an association on one NIC fails although another NIC is missing or unreadable", () => {
      const nic2 = `${nicId}-2`;
      expect(
        outcome(vm([{ id: nic2 }, { id: nicId }]), [
          nic([config({ publicIPAddress: { id: `${pipId}-bound` } })]),
        ]),
      ).toBe("fail");
      const unreadable = resource({
        providerType: T.nic,
        externalId: nic2,
        name: "nic2",
        properties: { ipConfigurations: [{ name: "c" }] },
      });
      expect(
        outcome(vm([{ id: nic2 }, { id: nicId }]), [
          unreadable,
          nic([config({ publicIPAddress: { id: `${pipId}-bound` } })]),
        ]),
      ).toBe("fail");
    });
    it("an association in a later IP configuration fails after an unreadable one", () =>
      expect(
        outcome(vm([{ id: nicId }]), [
          nic([{ name: "c0" }, config({ publicIPAddress: { id: `${pipId}-bound` } })]),
        ]),
      ).toBe("fail"));
  });

  // CX-R1-01: a document Azure did not return in this run is not current evidence.
  describe("not-returned documents (CX-R1-01)", () => {
    const since = "2026-12-12T00:00:00Z";
    const notReturned = (r: Resource): Resource => ({ ...r, missingSince: since });
    const evaluate = (v: Resource, returned: Resource[], kept: Resource[]) =>
      evaluateResources([v, ...returned], [], kept).find(
        (x) => x.rule.id === "vm.public_ip_exposure" && x.resource.id === v.id,
      )!.outcome;

    it("a not-returned public IP leaves a NIC without association unknown, not pass", () => {
      const o = evaluate(
        vm([{ id: nicId }]),
        [nic([config({})])],
        [notReturned(returnedPip("gone"))],
      );
      expect(o.result).toBe("unknown");
      expect(o.evidence).toMatchObject({ notReturned: "publicIpAddress", publicIp: "gone", since });
      // The NIC's current ARM document settles it: the association lives on the NIC.
      expect(
        evaluate(armOne([armConfig({})]), [nic([config({})])], [notReturned(returnedPip("gone"))])
          .result,
      ).toBe("pass");
    });
    it("a not-returned NIC leaves the VM unknown, even if its stored document shows nothing bound", () => {
      const o = evaluate(vm([{ id: nicId }]), [], [notReturned(nic([config({})]))]);
      expect(o).toMatchObject({
        result: "unknown",
        evidence: { notReturned: "network interface" },
      });
    });
    it("a not-returned NIC's stale association is not a current failure either", () =>
      expect(
        evaluate(
          vm([{ id: nicId }]),
          [returnedPip("bound")],
          [notReturned(nic([config({ publicIPAddress: { id: `${pipId}-bound` } })]))],
        ).result,
      ).toBe("unknown"));
    it("a current association still fails when a not-returned public IP exists", () =>
      expect(
        evaluate(
          vm([{ id: nicId }]),
          [nic([config({ publicIPAddress: { id: `${pipId}-bound` } })]), returnedPip("bound")],
          [notReturned(returnedPip("gone"))],
        ).result,
      ).toBe("fail"));
    it("documented omission on returned documents still passes (CBD-17d)", () =>
      expect(
        evaluate(armOne([armConfig({})]), [nic([config({})]), returnedPip("free")], []).result,
      ).toBe("pass"));
    it("a NIC not returned by Resource Graph but read from ARM is current evidence", () =>
      expect(evaluate(armOne([armConfig({})]), [], [notReturned(nic([config({})]))]).result).toBe(
        "pass",
      ));
    it("a resource that was not returned is never evaluated itself", () => {
      const keptVm = notReturned(vm([{ id: nicId }]));
      expect(
        evaluateResources([keptVm, nic([config({})])], []).some((e) => e.resource.id === keptVm.id),
      ).toBe(false);
      expect(
        evaluateResources([nic([config({})])], [], [keptVm]).some(
          (e) => e.resource.id === keptVm.id,
        ),
      ).toBe(false);
    });
  });
});

describe("VM public IP: current Azure Resource Manager evidence (CX-R2-01, CX-R2-03)", () => {
  const SUB = "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg/providers";
  const nic1 = `${SUB}/Microsoft.Network/networkInterfaces/nic1`;
  const nic2 = `${SUB}/Microsoft.Network/networkInterfaces/nic2`;
  const pipId = `${SUB}/Microsoft.Network/publicIPAddresses/pip1`;
  const cfg = (nic: string, p: Record<string, unknown> = {}, name = "ipconfig1") => ({
    id: `${nic}/ipConfigurations/${name}`,
    name,
    properties: { privateIPAllocationMethod: "Dynamic", ...p },
  });
  const inventoried = (id: string, configs: unknown[]) =>
    resource({
      providerType: T.nic,
      externalId: id,
      name: id.split("/").pop()!,
      properties: { ipConfigurations: configs },
    });
  /** A VM whose Resource Graph document lists `rgList`, with ARM evidence `network`. */
  const vmArm = (network: Record<string, unknown> | undefined, rgList = [nic1], extra = {}) =>
    resource({
      providerType: T.vm,
      properties: {
        networkProfile: { networkInterfaces: rgList.map((id) => ({ id })) },
        _cloudledger: { ...(network ? { network } : {}), ...extra },
      },
    });
  const net = (list: unknown, nics: Record<string, unknown>) => ({
    readAt: "2026-12-13T10:00:00.000Z",
    networkInterfaces: list,
    nics: Object.fromEntries(Object.entries(nics).map(([k, v]) => [k.toLowerCase(), v])),
  });
  const bound = (target: string) =>
    resource({
      providerType: T.pip,
      externalId: pipId,
      name: "pip1",
      properties: {
        publicIPAllocationMethod: "Static",
        provisioningState: "Succeeded",
        ipConfiguration: { id: `${target}/ipConfigurations/ipconfig1` },
      },
    });
  const check = (v: Resource, extra: Resource[] = []) => run("vm.public_ip_exposure", v, extra);

  it("never-inventoried public IP: an ARM NIC showing the association fails although Resource Graph shows none", () =>
    expect(
      check(
        vmArm(
          net([nic1], {
            [nic1]: { ipConfigurations: [cfg(nic1, { publicIPAddress: { id: pipId } })] },
          }),
        ),
        [inventoried(nic1, [cfg(nic1)])],
      ),
    ).toEqual({ result: "fail", evidence: { publicIps: ["pip1"] } }));
  it("passes on ARM documents for every NIC, recording the source and read time", () =>
    expect(
      check(vmArm(net([nic1], { [nic1]: { ipConfigurations: [cfg(nic1)] } })), [
        inventoried(nic1, [cfg(nic1)]),
      ]),
    ).toEqual({
      result: "pass",
      evidence: {
        networkInterfaces: 1,
        source: "Azure Resource Manager",
        readAt: "2026-12-13T10:00:00.000Z",
      },
    }));
  it("uses ARM's NIC list: a NIC Resource Graph does not list is read and can fail", () =>
    expect(
      check(
        vmArm(
          net([nic1, nic2], {
            [nic1]: { ipConfigurations: [cfg(nic1)] },
            [nic2]: { ipConfigurations: [cfg(nic2, { publicIPAddress: { id: pipId } })] },
          }),
        ),
        [inventoried(nic1, [cfg(nic1)])],
      ).result,
    ).toBe("fail"));
  it("a NIC only Resource Graph associates with the VM is not evidence for it", () =>
    expect(
      check(vmArm(net([nic1], { [nic1]: { ipConfigurations: [cfg(nic1)] } }), [nic1, nic2]), [
        inventoried(nic1, [cfg(nic1)]),
        inventoried(nic2, [cfg(nic2, { publicIPAddress: { id: pipId } })]),
      ]).result,
    ).toBe("pass"));
  it("a listed NIC whose ARM read failed leaves it unknown with the reason", () =>
    expect(
      check(
        vmArm(
          net([nic1, nic2], {
            [nic1]: { ipConfigurations: [cfg(nic1)] },
            [nic2]: { unavailable: "HTTP 429" },
          }),
        ),
        [inventoried(nic1, [cfg(nic1)]), inventoried(nic2, [cfg(nic2)])],
      ),
    ).toEqual({
      result: "unknown",
      evidence: {
        notRead: "network interface (Azure Resource Manager)",
        nic: "nic2",
        reason: "HTTP 429",
      },
    }));
  it("a listed NIC whose ARM read failed still fails on its inventoried association (CX-R1-02)", () =>
    expect(
      check(vmArm(net([nic1], { [nic1]: { unavailable: "HTTP 403" } })), [
        inventoried(nic1, [cfg(nic1, { publicIPAddress: { id: pipId } })]),
      ]).result,
    ).toBe("fail"));
  it("a VM whose ARM read failed is unknown with the reason, never a pass", () =>
    expect(
      check(
        vmArm(undefined, [nic1], {
          unavailable: {
            network: "Virtual machine network interfaces could not be read (HTTP 403).",
          },
        }),
        [inventoried(nic1, [cfg(nic1)])],
      ),
    ).toEqual({
      result: "unknown",
      evidence: {
        notRead: "Azure Resource Manager network documents",
        reason: "Virtual machine network interfaces could not be read (HTTP 403).",
      },
    }));
  it("an unreadable ARM NIC list or reference is unknown", () => {
    expect(check(vmArm(net(null, {})), [inventoried(nic1, [cfg(nic1)])]).result).toBe("unknown");
    expect(
      check(vmArm(net([nic1, null], { [nic1]: { ipConfigurations: [cfg(nic1)] } })), [
        inventoried(nic1, [cfg(nic1)]),
      ]).result,
    ).toBe("unknown");
    expect(
      check(vmArm(net([nic1], { [nic1]: { ipConfigurations: null } })), [
        inventoried(nic1, [cfg(nic1)]),
      ]).result,
    ).toBe("unknown");
  });
  it("conflict: a returned public IP points at a configuration whose ARM document shows none → unknown", () => {
    const o = check(vmArm(net([nic1], { [nic1]: { ipConfigurations: [cfg(nic1)] } })), [
      inventoried(nic1, [cfg(nic1)]),
      bound(nic1),
    ]);
    expect(o.result).toBe("unknown");
    expect(o.evidence).toMatchObject({ conflicting: ["pip1"] });
  });
  it("agreement: a public IP and the ARM NIC showing the same association fail", () =>
    expect(
      check(
        vmArm(
          net([nic1], {
            [nic1]: { ipConfigurations: [cfg(nic1, { publicIPAddress: { id: pipId } })] },
          }),
        ),
        [inventoried(nic1, [cfg(nic1)]), bound(nic1)],
      ).result,
    ).toBe("fail"));
  it("a conflict never hides a proven association on another NIC", () =>
    expect(
      check(
        vmArm(
          net([nic1, nic2], {
            [nic1]: { ipConfigurations: [cfg(nic1)] },
            [nic2]: { ipConfigurations: [cfg(nic2, { publicIPAddress: { id: `${pipId}-2` } })] },
          }),
        ),
        [bound(nic1)],
      ).result,
    ).toBe("fail"));

  describe("evidence precedence within one IP configuration (CX-R2-03)", () => {
    for (const allocation of [undefined, null, "Other"])
      for (const source of ["arm", "inventory"] as const)
        it(`association with privateIPAllocationMethod ${String(allocation)} fails (${source})`, () => {
          const c = {
            id: `${nic1}/ipConfigurations/ipconfig1`,
            properties: {
              ...(allocation === undefined ? {} : { privateIPAllocationMethod: allocation }),
              publicIPAddress: { id: pipId },
            },
          };
          const v =
            source === "arm"
              ? vmArm(net([nic1], { [nic1]: { ipConfigurations: [c] } }))
              : vmArm(undefined);
          expect(check(v, [inventoried(nic1, [c])])).toEqual({
            result: "fail",
            evidence: { publicIps: ["pip1"] },
          });
        });
    it("in either order of configurations", () => {
      const assoc = {
        id: `${nic1}/ipConfigurations/a`,
        properties: { publicIPAddress: { id: pipId } },
      };
      const odd = {
        id: `${nic1}/ipConfigurations/b`,
        properties: { privateIPAllocationMethod: "x" },
      };
      for (const configs of [
        [assoc, odd],
        [odd, assoc],
      ])
        expect(check(vmArm(net([nic1], { [nic1]: { ipConfigurations: configs } }))).result).toBe(
          "fail",
        );
    });
    it("an unreadable configuration without an association stays unknown", () =>
      expect(
        check(
          vmArm(
            net([nic1], {
              [nic1]: {
                ipConfigurations: [{ id: "x", properties: { privateIPAllocationMethod: null } }],
              },
            }),
          ),
        ).result,
      ).toBe("unknown"));
  });
});

describe("unknown never changes a finding", () => {
  const unknownCases = Object.entries(MATRIX).flatMap(([ruleId, cases]) =>
    cases
      .filter(([, , expected]) => expected === "unknown")
      .map(([label, r]) => [ruleId, label, r] as const),
  );

  it.each(unknownCases.map(([ruleId, label, r]) => [`${ruleId}: ${label}`, ruleId, r] as const))(
    "%s",
    (_label, ruleId, r) => {
      const evaluations = evaluateResources([r], []).filter((e) => e.rule.id === ruleId);
      const key = findingDedupeKey(ruleId, r);
      for (const status of ["open", "acknowledged", "in_progress", "resolved"] as const)
        expect(reconcileFindings(evaluations, new Map([[key, { id: "f", status }]]))).toEqual([]);
      expect(reconcileFindings(evaluations, new Map())).toEqual([]);
    },
  );
});
