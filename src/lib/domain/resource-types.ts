import type { Provider, ResourceCategory } from "./types";

/**
 * Provider resource type metadata.
 *
 * Known Azure types get a friendly label and a category. Every other type is still
 * categorized by its resource provider namespace, so unknown resource types appear in the
 * inventory without any type-specific code.
 */
interface TypeInfo {
  label: string;
  category: ResourceCategory;
}

const AZURE_TYPES: Record<string, TypeInfo> = {
  "microsoft.compute/virtualmachines": { label: "Virtual Machine", category: "compute" },
  "microsoft.compute/virtualmachinescalesets": { label: "VM Scale Set", category: "compute" },
  "microsoft.compute/disks": { label: "Managed Disk", category: "storage" },
  "microsoft.compute/snapshots": { label: "Disk Snapshot", category: "storage" },
  "microsoft.compute/availabilitysets": { label: "Availability Set", category: "compute" },
  "microsoft.web/sites": { label: "App Service", category: "app_hosting" },
  "microsoft.web/sites/functionapp": { label: "Function App", category: "app_hosting" },
  "microsoft.web/serverfarms": { label: "App Service Plan", category: "app_hosting" },
  "microsoft.web/staticsites": { label: "Static Web App", category: "app_hosting" },
  "microsoft.app/containerapps": { label: "Container App", category: "containers" },
  "microsoft.app/managedenvironments": {
    label: "Container Apps Environment",
    category: "containers",
  },
  "microsoft.sql/servers": { label: "SQL Server", category: "databases" },
  "microsoft.sql/servers/databases": { label: "SQL Database", category: "databases" },
  "microsoft.sql/servers/elasticpools": { label: "SQL Elastic Pool", category: "databases" },
  "microsoft.dbforpostgresql/flexibleservers": {
    label: "PostgreSQL Flexible Server",
    category: "databases",
  },
  "microsoft.dbformysql/flexibleservers": { label: "MySQL Flexible Server", category: "databases" },
  "microsoft.documentdb/databaseaccounts": { label: "Cosmos DB Account", category: "databases" },
  "microsoft.cache/redis": { label: "Azure Cache for Redis", category: "databases" },
  "microsoft.storage/storageaccounts": { label: "Storage Account", category: "storage" },
  "microsoft.network/virtualnetworks": { label: "Virtual Network", category: "networking" },
  "microsoft.network/virtualnetworks/subnets": { label: "Subnet", category: "networking" },
  "microsoft.network/networkinterfaces": { label: "Network Interface", category: "networking" },
  "microsoft.network/networksecuritygroups": {
    label: "Network Security Group",
    category: "networking",
  },
  "microsoft.network/publicipaddresses": { label: "Public IP Address", category: "networking" },
  "microsoft.network/loadbalancers": { label: "Load Balancer", category: "networking" },
  "microsoft.network/applicationgateways": { label: "Application Gateway", category: "networking" },
  "microsoft.network/privateendpoints": { label: "Private Endpoint", category: "networking" },
  "microsoft.network/privatednszones": { label: "Private DNS Zone", category: "networking" },
  "microsoft.network/natgateways": { label: "NAT Gateway", category: "networking" },
  "microsoft.network/frontdoors": { label: "Front Door", category: "networking" },
  "microsoft.cdn/profiles": { label: "CDN / Front Door Profile", category: "networking" },
  "microsoft.network/bastionhosts": { label: "Bastion Host", category: "networking" },
  "microsoft.keyvault/vaults": { label: "Key Vault", category: "security" },
  "microsoft.managedidentity/userassignedidentities": {
    label: "Managed Identity",
    category: "identity",
  },
  "microsoft.containerservice/managedclusters": { label: "AKS Cluster", category: "containers" },
  "microsoft.containerregistry/registries": { label: "Container Registry", category: "containers" },
  "microsoft.operationalinsights/workspaces": {
    label: "Log Analytics Workspace",
    category: "monitoring",
  },
  "microsoft.insights/components": { label: "Application Insights", category: "monitoring" },
  "microsoft.insights/actiongroups": { label: "Action Group", category: "monitoring" },
  "microsoft.insights/metricalerts": { label: "Metric Alert", category: "monitoring" },
  "microsoft.servicebus/namespaces": { label: "Service Bus Namespace", category: "messaging" },
  "microsoft.eventhub/namespaces": { label: "Event Hubs Namespace", category: "messaging" },
  "microsoft.eventgrid/topics": { label: "Event Grid Topic", category: "messaging" },
  "microsoft.cognitiveservices/accounts": { label: "Azure AI Services Account", category: "ai" },
  "microsoft.machinelearningservices/workspaces": {
    label: "Machine Learning Workspace",
    category: "ai",
  },
  "microsoft.search/searchservices": { label: "AI Search Service", category: "ai" },
  "microsoft.recoveryservices/vaults": { label: "Recovery Services Vault", category: "security" },
  "microsoft.automation/automationaccounts": { label: "Automation Account", category: "other" },
  "microsoft.logic/workflows": { label: "Logic App", category: "app_hosting" },
  "microsoft.apimanagement/service": { label: "API Management", category: "app_hosting" },
};

/**
 * Names Microsoft uses for further types (C7.3). Only the label is set here: their category
 * still follows the namespace, so nothing stored changes. A type is listed only when its name is
 * documented by Microsoft; any other type keeps the generic label made from its own name.
 */
const AZURE_TYPE_LABELS: Record<string, string> = {
  "microsoft.network/dnszones": "DNS Zone",
  "microsoft.network/networkwatchers": "Network Watcher",
  "microsoft.alertsmanagement/smartdetectoralertrules": "Smart Detector Alert Rule",
  "microsoft.insights/webtests": "Availability Test",
  "microsoft.web/connections": "API Connection",
  "microsoft.automation/automationaccounts/runbooks": "Automation Runbook",
  "microsoft.visualstudio/account": "Azure DevOps Organization",
  // The billing link of a customer directory, not the directory itself.
  "microsoft.azureactivedirectory/ciamdirectories": "Microsoft Entra External ID Tenant",
  "microsoft.azureactivedirectory/b2cdirectories": "Azure AD B2C Tenant",
};

const AZURE_NAMESPACE_CATEGORY: [RegExp, ResourceCategory][] = [
  [/^microsoft\.(compute|classiccompute|desktopvirtualization)\//, "compute"],
  [
    /^microsoft\.(containerservice|containerregistry|containerinstance|app|redhatopenshift)\//,
    "containers",
  ],
  [/^microsoft\.(network|cdn|classicnetwork)\//, "networking"],
  [/^microsoft\.(storage|classicstorage|storagesync|netapp|datalakestore)\//, "storage"],
  [/^microsoft\.(sql|dbfor\w+|documentdb|cache|synapse|kusto)\//, "databases"],
  [/^microsoft\.(managedidentity|aad|azureactivedirectory)\//, "identity"],
  [/^microsoft\.(keyvault|security|recoveryservices|dataprotection)\//, "security"],
  [/^microsoft\.(insights|operationalinsights|alertsmanagement|monitor|dashboard)\//, "monitoring"],
  [/^microsoft\.(web|logic|apimanagement|signalrservice)\//, "app_hosting"],
  [/^microsoft\.(servicebus|eventhub|eventgrid|relay|notificationhubs)\//, "messaging"],
  [/^microsoft\.(cognitiveservices|machinelearningservices|search|botservice)\//, "ai"],
];

export function normalizeProviderType(providerType: string): string {
  return providerType.trim().toLowerCase();
}

export function categorize(
  provider: Provider,
  providerType: string,
  kind?: string | null,
): ResourceCategory {
  const t = normalizeProviderType(providerType);
  if (provider === "azure") {
    if (t === "microsoft.web/sites" && kind?.toLowerCase().includes("functionapp"))
      return "app_hosting";
    const known = AZURE_TYPES[t];
    if (known) return known.category;
    for (const [re, cat] of AZURE_NAMESPACE_CATEGORY) if (re.test(t)) return cat;
  }
  return "other";
}

export function typeLabel(providerType: string, kind?: string | null): string {
  const t = normalizeProviderType(providerType);
  if (t === "microsoft.web/sites" && kind?.toLowerCase().includes("functionapp"))
    return "Function App";
  const known = AZURE_TYPES[t];
  if (known) return known.label;
  if (Object.hasOwn(AZURE_TYPE_LABELS, t)) return AZURE_TYPE_LABELS[t]!;
  // Generic fallback: "microsoft.foo/barBaz" -> "Bar Baz"
  const last = providerType.split("/").pop() ?? providerType;
  return last.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^\w/, (c) => c.toUpperCase());
}

/** Types that cannot carry Azure tags; governance tag/ownership checks skip them. */
const UNTAGGABLE_TYPES = new Set(["microsoft.network/virtualnetworks/subnets"]);

export function isTaggable(providerType: string): boolean {
  return !UNTAGGABLE_TYPES.has(normalizeProviderType(providerType));
}

export function isKnownType(providerType: string): boolean {
  return normalizeProviderType(providerType) in AZURE_TYPES;
}

export const CATEGORY_LABELS: Record<ResourceCategory, string> = {
  compute: "Compute",
  containers: "Containers",
  networking: "Networking",
  storage: "Storage",
  databases: "Databases",
  identity: "Identity",
  security: "Security",
  monitoring: "Monitoring",
  app_hosting: "Application hosting",
  messaging: "Messaging",
  ai: "AI services",
  other: "Other",
};

export const PROVIDER_LABELS: Record<Provider, string> = {
  azure: "Microsoft Azure",
  aws: "Amazon Web Services",
  gcp: "Google Cloud",
  digitalocean: "DigitalOcean",
  hetzner: "Hetzner Cloud",
};

/** Provider support status — only Azure is implemented in V1. */
export const PROVIDER_STATUS: Record<Provider, "implemented" | "planned"> = {
  azure: "implemented",
  aws: "planned",
  gcp: "planned",
  digitalocean: "planned",
  hetzner: "planned",
};

/** Deep link into the native portal. Only well-formed ARM ids produce a link. */
export function portalUrl(
  provider: Provider,
  externalId: string,
  tenantId?: string | null,
): string | null {
  if (provider !== "azure") return null;
  if (!/^\/subscriptions\/[0-9a-f-]{36}\//i.test(externalId)) return null;
  const tenant = tenantId && /^[0-9a-f-]{36}$/i.test(tenantId) ? `@${tenantId}` : "";
  return `https://portal.azure.com/#${tenant}/resource${encodeURI(externalId)}`;
}
