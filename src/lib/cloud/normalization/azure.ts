import { sanitizeConfig, configHash } from "@/lib/domain/config-diff";
import { categorize, normalizeProviderType } from "@/lib/domain/resource-types";
import type {
  RelationshipOrigin,
  RelationshipType,
  ResourceCategory,
  Tags,
} from "@/lib/domain/types";

/**
 * Pure Azure normalization: turns Azure Resource Graph / ARM resource documents into
 * CloudLedger's provider-independent resource model and extracts relationships that are
 * provable from configuration. Shared by the synchronization engine (server) and the
 * synthetic demo dataset (browser), so both exercise exactly the same logic.
 */

export interface ArmResource {
  id: string;
  name: string;
  type: string;
  kind?: string | null;
  location?: string | null;
  resourceGroup?: string | null;
  subscriptionId?: string | null;
  tags?: Record<string, string> | null;
  sku?: { name?: string; tier?: string } | null;
  identity?: { type?: string; userAssignedIdentities?: Record<string, unknown> | null } | null;
  managedBy?: string | null;
  properties?: Record<string, unknown> | null;
}

export interface NormalizedResource {
  externalId: string;
  subscriptionExternalId: string;
  name: string;
  providerType: string;
  category: ResourceCategory;
  region: string | null;
  resourceGroup: string | null;
  sku: string | null;
  kind: string | null;
  status: string | null;
  tags: Tags;
  properties: Record<string, unknown>;
  configHash: string;
  derived: boolean;
}

export interface RelationshipRef {
  sourceExternalId: string;
  targetExternalId: string;
  type: RelationshipType;
  origin: RelationshipOrigin;
  evidence: string;
}

export interface ParsedArmId {
  subscriptionId: string;
  resourceGroup: string | null;
  providerNamespace: string | null;
  type: string;
  name: string;
}

const ARM_ID =
  /^\/subscriptions\/([0-9a-f-]{36})(?:\/resourcegroups\/([^/]+))?(?:\/providers\/([^/]+)\/(.+))?$/i;

export function parseArmId(id: string): ParsedArmId | null {
  const m = ARM_ID.exec(id.trim());
  if (!m) return null;
  const [, subscriptionId, resourceGroup, ns, rest] = m;
  if (!ns || !rest) {
    return {
      subscriptionId: subscriptionId!,
      resourceGroup: resourceGroup ?? null,
      providerNamespace: null,
      type: "",
      name: resourceGroup ?? subscriptionId!,
    };
  }
  const parts = rest.split("/");
  const typeParts: string[] = [ns];
  let name = "";
  for (let i = 0; i < parts.length; i += 2) {
    typeParts.push(parts[i]!);
    name = parts[i + 1] ?? "";
  }
  return {
    subscriptionId: subscriptionId!,
    resourceGroup: resourceGroup ?? null,
    providerNamespace: ns,
    type: typeParts.join("/").toLowerCase(),
    name,
  };
}

export function armKey(id: string): string {
  return id.trim().toLowerCase().replace(/\/+$/, "");
}

/** Parent id of a child resource (e.g. a SQL database's server). */
export function parentArmId(id: string): string | null {
  const parsed = parseArmId(id);
  if (!parsed || parsed.type.split("/").length <= 2) return null;
  return id.replace(/\/[^/]+\/[^/]+$/, "");
}

function statusOf(r: ArmResource): string | null {
  const props = r.properties ?? {};
  const power = (
    props.extended as { instanceView?: { powerState?: { code?: string } } } | undefined
  )?.instanceView?.powerState?.code;
  if (typeof power === "string") return power;
  if (typeof props.state === "string") return props.state;
  if (typeof props.status === "string") return props.status;
  if (typeof props.provisioningState === "string") return props.provisioningState;
  return null;
}

function skuOf(r: ArmResource): string | null {
  const props = r.properties ?? {};
  const vmSize = (props.hardwareProfile as { vmSize?: string } | undefined)?.vmSize;
  return vmSize ?? r.sku?.name ?? r.sku?.tier ?? null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function idsAt(value: unknown, path: string[]): string[] {
  let level: unknown[] = [value];
  for (const key of path) {
    const next: unknown[] = [];
    for (const item of level) {
      if (item == null || typeof item !== "object") continue;
      if (key === "[]") {
        if (Array.isArray(item)) next.push(...item);
        continue;
      }
      const rec = item as Record<string, unknown>;
      const k = Object.keys(rec).find((x) => x.toLowerCase() === key.toLowerCase());
      if (k !== undefined) next.push(rec[k]);
    }
    level = next;
  }
  return level.filter((v): v is string => typeof v === "string" && v.startsWith("/subscriptions/"));
}

export function normalizeAzureResource(r: ArmResource): NormalizedResource[] {
  const parsed = parseArmId(r.id);
  const providerType = normalizeProviderType(r.type);
  const properties: Record<string, unknown> = { ...(r.properties ?? {}) };
  // An identity object without a type is not "None": the type is recorded only as reported,
  // so app.no_managed_identity stays unknown instead of failing on a fabricated value (B4).
  if (r.identity)
    properties.identity = {
      ...(typeof r.identity.type === "string" ? { type: r.identity.type } : {}),
      userAssignedIdentities: Object.keys(r.identity.userAssignedIdentities ?? {}),
    };
  // F-07: nothing is recorded for a property Azure did not return. Resource Graph may omit
  // properties, so a missing identity or association is unknown, not "none".
  if (r.sku) properties.sku = r.sku;
  if (r.managedBy) properties.managedBy = r.managedBy;
  const sanitized = sanitizeConfig(properties) as Record<string, unknown>;
  const base: NormalizedResource = {
    externalId: r.id,
    subscriptionExternalId: (r.subscriptionId ?? parsed?.subscriptionId ?? "").toLowerCase(),
    name: r.name,
    providerType,
    category: categorize("azure", providerType, r.kind),
    region: str(r.location)?.toLowerCase() ?? null,
    resourceGroup: r.resourceGroup ?? parsed?.resourceGroup ?? null,
    sku: skuOf(r),
    kind: r.kind ?? null,
    status: statusOf(r),
    tags: Object.fromEntries(
      Object.entries(r.tags ?? {}).filter(([k]) => !k.startsWith("hidden-")),
    ),
    properties: sanitized,
    configHash: configHash({ tags: r.tags ?? {}, properties: sanitized }),
    derived: false,
  };
  const out = [base];
  // Subnets are nested inside virtual networks in Resource Graph; emit them as resources so
  // that network topology can be visualized.
  if (providerType === "microsoft.network/virtualnetworks") {
    const subnets = (r.properties?.subnets as ArmResource[] | undefined) ?? [];
    for (const s of subnets) {
      if (!s?.id || !s.name) continue;
      const sp = sanitizeConfig({
        addressPrefix: (s.properties as Record<string, unknown> | undefined)?.addressPrefix ?? null,
        networkSecurityGroup:
          (s.properties as Record<string, unknown> | undefined)?.networkSecurityGroup ?? null,
        privateEndpointNetworkPolicies:
          (s.properties as Record<string, unknown> | undefined)?.privateEndpointNetworkPolicies ??
          null,
      }) as Record<string, unknown>;
      out.push({
        ...base,
        externalId: s.id,
        name: s.name,
        providerType: "microsoft.network/virtualnetworks/subnets",
        category: "networking",
        sku: null,
        kind: null,
        status: null,
        tags: {},
        properties: sp,
        configHash: configHash(sp),
        derived: true,
      });
    }
    base.properties = {
      ...base.properties,
      subnets: subnets.map((s) => ({ id: s.id, name: s.name })),
    };
    base.configHash = configHash({ tags: base.tags, properties: base.properties });
  }
  return out;
}

/**
 * Relationships proven by resource configuration ("verified"), plus the documented
 * `hidden-link:` tag convention that Azure applies to Application Insights ("inferred").
 * Nothing is derived from co-location (same resource group or region).
 */
export function extractAzureRelationships(r: ArmResource): RelationshipRef[] {
  const t = normalizeProviderType(r.type);
  const props = r.properties ?? {};
  const rels: RelationshipRef[] = [];
  const add = (
    source: string,
    target: string,
    type: RelationshipType,
    evidence: string,
    origin: RelationshipOrigin = "verified",
  ) => {
    if (source && target && armKey(source) !== armKey(target))
      rels.push({ sourceExternalId: source, targetExternalId: target, type, origin, evidence });
  };

  for (const uai of Object.keys(r.identity?.userAssignedIdentities ?? {}))
    add(r.id, uai, "uses_identity", "identity.userAssignedIdentities");

  switch (t) {
    case "microsoft.compute/virtualmachines":
      for (const nic of idsAt(props, ["networkProfile", "networkInterfaces", "[]", "id"]))
        add(nic, r.id, "attached_to", "networkProfile.networkInterfaces");
      for (const disk of idsAt(props, ["storageProfile", "osDisk", "managedDisk", "id"]))
        add(disk, r.id, "attached_to", "storageProfile.osDisk");
      for (const disk of idsAt(props, ["storageProfile", "dataDisks", "[]", "managedDisk", "id"]))
        add(disk, r.id, "attached_to", "storageProfile.dataDisks");
      break;
    case "microsoft.compute/disks":
      if (str(r.managedBy)) add(r.id, r.managedBy!, "attached_to", "managedBy");
      break;
    case "microsoft.network/networkinterfaces":
      for (const subnet of idsAt(props, ["ipConfigurations", "[]", "properties", "subnet", "id"]))
        add(r.id, subnet, "member_of", "ipConfigurations.subnet");
      for (const pip of idsAt(props, [
        "ipConfigurations",
        "[]",
        "properties",
        "publicIPAddress",
        "id",
      ]))
        add(pip, r.id, "attached_to", "ipConfigurations.publicIPAddress");
      for (const nsg of idsAt(props, ["networkSecurityGroup", "id"]))
        add(r.id, nsg, "secured_by", "networkSecurityGroup");
      for (const vm of idsAt(props, ["virtualMachine", "id"]))
        add(r.id, vm, "attached_to", "virtualMachine");
      break;
    case "microsoft.network/virtualnetworks":
      for (const subnet of (props.subnets as ArmResource[] | undefined) ?? []) {
        if (!subnet?.id) continue;
        add(subnet.id, r.id, "member_of", "virtualNetwork.subnets");
        for (const nsg of idsAt(subnet.properties, ["networkSecurityGroup", "id"]))
          add(subnet.id, nsg, "secured_by", "subnet.networkSecurityGroup");
      }
      break;
    case "microsoft.network/loadbalancers":
      for (const pip of idsAt(props, [
        "frontendIPConfigurations",
        "[]",
        "properties",
        "publicIPAddress",
        "id",
      ]))
        add(pip, r.id, "attached_to", "frontendIPConfigurations.publicIPAddress");
      break;
    case "microsoft.network/applicationgateways":
      for (const pip of idsAt(props, [
        "frontendIPConfigurations",
        "[]",
        "properties",
        "publicIPAddress",
        "id",
      ]))
        add(pip, r.id, "attached_to", "frontendIPConfigurations.publicIPAddress");
      for (const subnet of idsAt(props, [
        "gatewayIPConfigurations",
        "[]",
        "properties",
        "subnet",
        "id",
      ]))
        add(r.id, subnet, "member_of", "gatewayIPConfigurations.subnet");
      break;
    case "microsoft.network/privateendpoints":
      for (const target of idsAt(props, [
        "privateLinkServiceConnections",
        "[]",
        "properties",
        "privateLinkServiceId",
      ]))
        add(r.id, target, "private_link", "privateLinkServiceConnections");
      for (const subnet of idsAt(props, ["subnet", "id"])) add(r.id, subnet, "member_of", "subnet");
      break;
    case "microsoft.web/sites":
      for (const plan of idsAt(props, ["serverFarmId"]))
        add(r.id, plan, "hosted_on", "serverFarmId");
      for (const subnet of idsAt(props, ["virtualNetworkSubnetId"]))
        add(r.id, subnet, "connects_to", "virtualNetworkSubnetId (VNet integration)");
      break;
    case "microsoft.sql/servers/databases": {
      const parent = parentArmId(r.id);
      if (parent) add(r.id, parent, "member_of", "parent resource");
      break;
    }
    case "microsoft.containerservice/managedclusters":
      for (const subnet of idsAt(props, ["agentPoolProfiles", "[]", "vnetSubnetID"]))
        add(r.id, subnet, "member_of", "agentPoolProfiles.vnetSubnetID");
      for (const law of idsAt(props, [
        "addonProfiles",
        "omsagent",
        "config",
        "logAnalyticsWorkspaceResourceID",
      ]))
        add(r.id, law, "depends_on", "addonProfiles.omsagent");
      break;
    case "microsoft.insights/components":
      for (const law of idsAt(props, ["WorkspaceResourceId"]))
        add(r.id, law, "depends_on", "WorkspaceResourceId");
      for (const [tag] of Object.entries(r.tags ?? {})) {
        if (tag.toLowerCase().startsWith("hidden-link:/subscriptions/"))
          add(
            r.id,
            tag.slice("hidden-link:".length),
            "monitors",
            "hidden-link tag (Azure convention)",
            "inferred",
          );
      }
      break;
  }
  const seen = new Set<string>();
  return rels.filter((x) => {
    const k = `${armKey(x.sourceExternalId)}|${armKey(x.targetExternalId)}|${x.type}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
