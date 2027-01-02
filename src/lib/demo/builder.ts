import type { ArmResource } from "@/lib/cloud/normalization/azure";
import type { HealthState } from "@/lib/domain/types";

/**
 * Builds Azure Resource Graph–shaped documents for the synthetic demo estate. The documents
 * go through the same normalization and relationship extraction as real Azure data.
 */

export interface MetricProfile {
  cpu?: number;
  memory?: number;
  requests?: number;
  errorRate?: number;
  responseMs?: number;
  dtu?: number;
  storagePct?: number;
  availability?: number;
}

export type CostPattern = "steady" | "weekday" | "growth" | "usage";

export interface DemoResourceSpec {
  arm: ArmResource;
  /** Approximate monthly cost in the client's billing currency; 0 = not billed directly. */
  monthlyCost: number;
  /** Cost Management meter category. */
  service: string;
  costPattern: CostPattern;
  createdDaysAgo: number;
  deletedDaysAgo?: number;
  health: HealthState;
  metrics?: MetricProfile;
}

export interface NsgRuleSpec {
  name: string;
  priority: number;
  port: string;
  source: string;
  access?: "Allow" | "Deny";
  protocol?: string;
}

export interface ResourceOptions {
  tags?: Record<string, string | null>;
  monthlyCost?: number;
  service?: string;
  costPattern?: CostPattern;
  createdDaysAgo?: number;
  deletedDaysAgo?: number;
  health?: HealthState;
  metrics?: MetricProfile;
}

const VM_PRICES: Record<string, number> = {
  Standard_B2s: 35,
  Standard_B2ms: 61,
  Standard_B4ms: 122,
  Standard_D2s_v5: 81,
  Standard_D4s_v5: 162,
  Standard_D8s_v5: 324,
  Standard_E4s_v5: 213,
};

export function vmMonthlyPrice(size: string, os: "Linux" | "Windows"): number {
  const base = VM_PRICES[size] ?? 100;
  return os === "Windows" ? Math.round(base * 1.6) : base;
}

/** `count` diagnostic settings sending `category` to a workspace (collector shape). */
function auditSettings(count: number, category: string) {
  return Array.from({ length: count }, (_, i) => ({
    name: `to-workspace-${i + 1}`,
    destination: true,
    logs: [{ category, categoryGroup: null, enabled: true }],
  }));
}

export class ResourceGroup {
  readonly specs: DemoResourceSpec[] = [];

  constructor(
    readonly subscriptionId: string,
    readonly name: string,
    readonly location: string,
    readonly defaultTags: Record<string, string>,
    private readonly defaultCreatedDaysAgo = 85,
  ) {}

  id(type: string, name: string): string {
    return `/subscriptions/${this.subscriptionId}/resourceGroups/${this.name}/providers/${type}/${name}`;
  }

  private add(
    type: string,
    name: string,
    properties: Record<string, unknown>,
    opts: ResourceOptions & {
      kind?: string;
      sku?: { name?: string; tier?: string };
      identity?: ArmResource["identity"];
      managedBy?: string;
      id?: string;
    } = {},
  ): string {
    const id = opts.id ?? this.id(type, name);
    const tags: Record<string, string> = { ...this.defaultTags };
    for (const [k, v] of Object.entries(opts.tags ?? {})) {
      if (v === null) delete tags[k];
      else tags[k] = v;
    }
    this.specs.push({
      arm: {
        id,
        name,
        type,
        kind: opts.kind ?? null,
        location: this.location,
        resourceGroup: this.name,
        subscriptionId: this.subscriptionId,
        tags,
        sku: opts.sku ?? null,
        identity: opts.identity ?? null,
        managedBy: opts.managedBy ?? null,
        properties: { provisioningState: "Succeeded", ...properties },
      },
      monthlyCost: opts.monthlyCost ?? 0,
      service: opts.service ?? "Other",
      costPattern: opts.costPattern ?? "steady",
      createdDaysAgo: opts.createdDaysAgo ?? this.defaultCreatedDaysAgo,
      deletedDaysAgo: opts.deletedDaysAgo,
      health: opts.health ?? "healthy",
      metrics: opts.metrics,
    });
    return id;
  }

  vnet(
    name: string,
    prefix: string,
    subnets: { name: string; prefix: string; nsg?: string }[],
    opts: ResourceOptions = {},
  ): { id: string; subnet: (name: string) => string } {
    const id = this.id("Microsoft.Network/virtualNetworks", name);
    this.add(
      "Microsoft.Network/virtualNetworks",
      name,
      {
        addressSpace: { addressPrefixes: [prefix] },
        enableDdosProtection: false,
        subnets: subnets.map((s) => ({
          id: `${id}/subnets/${s.name}`,
          name: s.name,
          type: "Microsoft.Network/virtualNetworks/subnets",
          properties: {
            addressPrefix: s.prefix,
            networkSecurityGroup: s.nsg ? { id: s.nsg } : null,
            privateEndpointNetworkPolicies: "Disabled",
          },
        })),
      },
      { ...opts, service: "Virtual Network" },
    );
    return { id, subnet: (n) => `${id}/subnets/${n}` };
  }

  nsg(name: string, rules: NsgRuleSpec[], opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.Network/networkSecurityGroups",
      name,
      {
        securityRules: rules.map((r) => ({
          name: r.name,
          properties: {
            access: r.access ?? "Allow",
            direction: "Inbound",
            priority: r.priority,
            protocol: r.protocol ?? "Tcp",
            sourceAddressPrefix: r.source,
            sourcePortRange: "*",
            destinationAddressPrefix: "*",
            destinationPortRange: r.port,
          },
        })),
        // Collected evidence, same shape as the worker's collectors (F-15): no setting.
        _cloudledger: { diagnosticSettings: [] },
      },
      { ...opts, service: "Virtual Network" },
    );
  }

  publicIp(name: string, attachedTo: string | null, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.Network/publicIPAddresses",
      name,
      {
        publicIPAllocationMethod: "Static",
        publicIPAddressVersion: "IPv4",
        ipAddress: null,
        ipConfiguration: attachedTo ? { id: attachedTo } : null,
      },
      {
        sku: { name: "Standard", tier: "Regional" },
        monthlyCost: 3.3,
        service: "Virtual Network",
        ...opts,
      },
    );
  }

  nic(
    name: string,
    subnetId: string,
    refs: { publicIp?: string; nsg?: string; vm?: string } = {},
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Network/networkInterfaces",
      name,
      {
        ipConfigurations: [
          {
            name: "ipconfig1",
            properties: {
              privateIPAllocationMethod: "Dynamic",
              subnet: { id: subnetId },
              publicIPAddress: refs.publicIp ? { id: refs.publicIp } : null,
            },
          },
        ],
        networkSecurityGroup: refs.nsg ? { id: refs.nsg } : null,
        virtualMachine: refs.vm ? { id: refs.vm } : null,
        enableAcceleratedNetworking: true,
      },
      { ...opts, service: "Virtual Network" },
    );
  }

  disk(
    name: string,
    sizeGb: number,
    sku: "Premium_LRS" | "StandardSSD_LRS" | "Standard_LRS",
    managedBy: string | null,
    opts: ResourceOptions & { osType?: "Linux" | "Windows" } = {},
  ): string {
    const perGb = sku === "Premium_LRS" ? 0.135 : sku === "StandardSSD_LRS" ? 0.075 : 0.045;
    return this.add(
      "Microsoft.Compute/disks",
      name,
      {
        diskSizeGB: sizeGb,
        diskState: managedBy ? "Attached" : "Unattached",
        osType: opts.osType,
        encryption: { type: "EncryptionAtRestWithPlatformKey" },
        networkAccessPolicy: "AllowAll",
      },
      {
        sku: { name: sku, tier: sku.startsWith("Premium") ? "Premium" : "Standard" },
        managedBy: managedBy ?? undefined,
        monthlyCost: Math.round(sizeGb * perGb * 100) / 100,
        service: "Storage",
        ...opts,
      },
    );
  }

  /**
   * A virtual machine with its NIC and OS disk (and optional public IP and data disks), wired
   * exactly like Azure does it.
   */
  vm(
    name: string,
    spec: {
      size: string;
      os: "Linux" | "Windows";
      subnet: string;
      nsg?: string;
      publicIp?: boolean;
      power?: "running" | "stopped" | "deallocated";
      dataDisksGb?: number[];
      backup?: boolean;
      identity?: string;
    },
    opts: ResourceOptions = {},
  ): { vm: string; nic: string; publicIp: string | null; disks: string[] } {
    const vmId = this.id("Microsoft.Compute/virtualMachines", name);
    const nicId = this.id("Microsoft.Network/networkInterfaces", `nic-${name}`);
    const power = spec.power ?? "running";
    const child: ResourceOptions = {
      tags: opts.tags,
      createdDaysAgo: opts.createdDaysAgo,
      deletedDaysAgo: opts.deletedDaysAgo,
    };
    const pip = spec.publicIp
      ? this.publicIp(`pip-${name}`, `${nicId}/ipConfigurations/ipconfig1`, child)
      : null;
    this.nic(
      `nic-${name}`,
      spec.subnet,
      { publicIp: pip ?? undefined, nsg: spec.nsg, vm: vmId },
      child,
    );
    const osDisk = this.disk(
      `osdisk-${name}`,
      spec.os === "Windows" ? 128 : 64,
      "Premium_LRS",
      vmId,
      { ...child, osType: spec.os },
    );
    const dataDisks = (spec.dataDisksGb ?? []).map((gb, i) =>
      this.disk(`disk-${name}-data${i + 1}`, gb, "Premium_LRS", vmId, child),
    );
    const compute = vmMonthlyPrice(spec.size, spec.os);
    this.add(
      "Microsoft.Compute/virtualMachines",
      name,
      {
        hardwareProfile: { vmSize: spec.size },
        storageProfile: {
          imageReference:
            spec.os === "Windows"
              ? {
                  publisher: "MicrosoftWindowsServer",
                  offer: "WindowsServer",
                  sku: "2022-datacenter-azure-edition",
                }
              : { publisher: "Canonical", offer: "ubuntu-24_04-lts", sku: "server" },
          osDisk: {
            osType: spec.os,
            name: `osdisk-${name}`,
            managedDisk: { id: osDisk, storageAccountType: "Premium_LRS" },
          },
          dataDisks: dataDisks.map((id, lun) => ({
            lun,
            name: id.split("/").pop(),
            managedDisk: { id },
          })),
        },
        osProfile: { computerName: name, adminUsername: "azureadmin" },
        networkProfile: { networkInterfaces: [{ id: nicId }] },
        securityProfile: { securityType: "TrustedLaunch" },
        extended: { instanceView: { powerState: { code: `PowerState/${power}` } } },
        _cloudledger: {
          backup: {
            subscriptions: 1,
            items: spec.backup ? [{ state: "ProtectionConfigured" }] : [],
          },
          // What the evidence collector reads from Azure Resource Manager in a live run
          // (CX-R2-01): the VM's NIC list and the NIC's IP configurations, matching the NIC.
          network: {
            networkInterfaces: [nicId],
            nics: {
              [nicId.toLowerCase()]: {
                ipConfigurations: [
                  {
                    id: `${nicId}/ipConfigurations/ipconfig1`,
                    properties: {
                      privateIPAllocationMethod: "Dynamic",
                      ...(pip ? { publicIPAddress: { id: pip } } : {}),
                    },
                  },
                ],
              },
            },
          },
        },
      },
      {
        identity: spec.identity
          ? { type: "UserAssigned", userAssignedIdentities: { [spec.identity]: {} } }
          : { type: "SystemAssigned" },
        monthlyCost: power === "deallocated" ? 0 : compute,
        service: "Virtual Machines",
        health: power === "deallocated" ? "unknown" : "healthy",
        ...opts,
      },
    );
    return { vm: vmId, nic: nicId, publicIp: pip, disks: [osDisk, ...dataDisks] };
  }

  plan(
    name: string,
    sku: { name: string; tier: string; capacity?: number },
    monthlyCost: number,
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Web/serverFarms",
      name,
      { numberOfWorkers: sku.capacity ?? 1, reserved: true, zoneRedundant: false },
      {
        kind: "linux",
        sku: { name: sku.name, tier: sku.tier },
        monthlyCost,
        service: "Azure App Service",
        ...opts,
      },
    );
  }

  site(
    name: string,
    planId: string,
    spec: {
      kind?: string;
      httpsOnly?: boolean;
      minTls?: string;
      ftps?: string;
      identity?: "SystemAssigned" | "None" | string;
      vnetSubnet?: string;
      runtime?: string;
    } = {},
    opts: ResourceOptions = {},
  ): string {
    const identity: ArmResource["identity"] =
      spec.identity === undefined || spec.identity === "SystemAssigned"
        ? { type: "SystemAssigned" }
        : spec.identity === "None"
          ? // Explicitly reported "no identity" (F-07: an absent identity is unknown).
            { type: "None" }
          : { type: "UserAssigned", userAssignedIdentities: { [spec.identity]: {} } };
    return this.add(
      "Microsoft.Web/sites",
      name,
      {
        serverFarmId: planId,
        state: "Running",
        httpsOnly: spec.httpsOnly ?? true,
        defaultHostName: `${name}.azurewebsites.net`,
        virtualNetworkSubnetId: spec.vnetSubnet ?? null,
        siteConfig: {
          minTlsVersion: spec.minTls ?? "1.2",
          ftpsState: spec.ftps ?? "Disabled",
          http20Enabled: true,
          linuxFxVersion: spec.runtime ?? "NODE|20-lts",
          alwaysOn: true,
        },
        // What the worker collects from …/config/web (Resource Graph omits it, F-15).
        _cloudledger: {
          webConfig: {
            minTlsVersion: spec.minTls ?? "1.2",
            scmMinTlsVersion: "1.2",
            ftpsState: spec.ftps ?? "Disabled",
          },
        },
      },
      {
        kind: spec.kind ?? "app,linux",
        identity,
        service: spec.kind?.includes("functionapp") ? "Functions" : "Azure App Service",
        ...opts,
      },
    );
  }

  logAnalytics(name: string, monthlyCost: number, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.OperationalInsights/workspaces",
      name,
      {
        retentionInDays: 30,
        sku: { name: "PerGB2018" },
        publicNetworkAccessForIngestion: "Enabled",
      },
      { monthlyCost, service: "Log Analytics", costPattern: "usage", ...opts },
    );
  }

  appInsights(
    name: string,
    workspaceId: string,
    appId: string,
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Insights/components",
      name,
      { Application_Type: "web", WorkspaceResourceId: workspaceId, IngestionMode: "LogAnalytics" },
      {
        kind: "web",
        monthlyCost: 12,
        service: "Azure Monitor",
        costPattern: "usage",
        ...opts,
        tags: { ...(opts.tags ?? {}), [`hidden-link:${appId}`]: "Resource" },
      },
    );
  }

  keyVault(
    name: string,
    spec: {
      purgeProtection: boolean;
      defaultAction: "Allow" | "Deny";
      publicAccess?: "Enabled" | "Disabled";
      diagnostics?: number;
    },
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.KeyVault/vaults",
      name,
      {
        tenantId: "00000000-0000-0000-0000-000000000000",
        sku: { family: "A", name: "standard" },
        enableRbacAuthorization: true,
        enableSoftDelete: true,
        softDeleteRetentionInDays: 90,
        enablePurgeProtection: spec.purgeProtection ? true : null,
        publicNetworkAccess: spec.publicAccess ?? "Enabled",
        networkAcls: { bypass: "AzureServices", defaultAction: spec.defaultAction, ipRules: [] },
        vaultUri: `https://${name}.vault.azure.net/`,
        _cloudledger: { diagnosticSettings: auditSettings(spec.diagnostics ?? 1, "AuditEvent") },
      },
      { monthlyCost: 2.5, service: "Key Vault", costPattern: "usage", ...opts },
    );
  }

  storage(
    name: string,
    spec: {
      publicBlob?: boolean;
      httpsOnly?: boolean;
      minTls?: string;
      defaultAction?: "Allow" | "Deny";
      publicAccess?: "Enabled" | "Disabled";
      kind?: string;
      sku?: string;
      hns?: boolean;
    } = {},
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Storage/storageAccounts",
      name,
      {
        allowBlobPublicAccess: spec.publicBlob ?? false,
        supportsHttpsTrafficOnly: spec.httpsOnly ?? true,
        minimumTlsVersion: spec.minTls ?? "TLS1_2",
        publicNetworkAccess: spec.publicAccess ?? "Enabled",
        networkAcls: { bypass: "AzureServices", defaultAction: spec.defaultAction ?? "Deny" },
        primaryEndpoints: {
          blob: `https://${name}.blob.core.windows.net/`,
          file: `https://${name}.file.core.windows.net/`,
        },
        isHnsEnabled: spec.hns ?? false,
        accessTier: "Hot",
        encryption: { keySource: "Microsoft.Storage" },
      },
      {
        kind: spec.kind ?? "StorageV2",
        sku: { name: spec.sku ?? "Standard_LRS", tier: "Standard" },
        service: "Storage",
        costPattern: "growth",
        metrics: { availability: 99.99 },
        ...opts,
      },
    );
  }

  sqlServer(
    name: string,
    spec: {
      firewall: { name: string; start: string; end: string }[];
      minTls?: string;
      publicAccess?: "Enabled" | "Disabled";
      diagnostics?: number;
    },
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Sql/servers",
      name,
      {
        version: "12.0",
        administratorLogin: "sqladmin",
        fullyQualifiedDomainName: `${name}.database.windows.net`,
        minimalTlsVersion: spec.minTls ?? "1.2",
        publicNetworkAccess: spec.publicAccess ?? "Enabled",
        _cloudledger: {
          sqlFirewall: {
            rules: spec.firewall.map((f) => ({
              name: f.name,
              startIpAddress: f.start,
              endIpAddress: f.end,
            })),
          },
          sqlAuditing: { state: (spec.diagnostics ?? 1) > 0 ? "Enabled" : "Disabled" },
        },
      },
      { service: "SQL Database", ...opts },
    );
  }

  sqlDatabase(
    serverId: string,
    name: string,
    sku: { name: string; tier: string },
    monthlyCost: number,
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Sql/servers/databases",
      name,
      {
        collation: "SQL_Latin1_General_CP1_CI_AS",
        maxSizeBytes: 268435456000,
        status: "Online",
        zoneRedundant: false,
        requestedBackupStorageRedundancy: "Geo",
      },
      {
        id: `${serverId}/databases/${name}`,
        sku,
        monthlyCost,
        service: "SQL Database",
        ...opts,
      },
    );
  }

  aks(
    name: string,
    spec: {
      subnet: string;
      workspace: string;
      rbac?: boolean;
      privateCluster?: boolean;
      authorizedRanges?: string[];
      nodes: number;
      vmSize: string;
      identity?: string;
    },
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.ContainerService/managedClusters",
      name,
      {
        kubernetesVersion: "1.31.2",
        dnsPrefix: name,
        enableRBAC: spec.rbac ?? true,
        agentPoolProfiles: [
          {
            name: "system",
            count: spec.nodes,
            vmSize: spec.vmSize,
            osType: "Linux",
            mode: "System",
            vnetSubnetID: spec.subnet,
          },
        ],
        apiServerAccessProfile: {
          enablePrivateCluster: spec.privateCluster ?? false,
          authorizedIPRanges: spec.authorizedRanges ?? [],
        },
        addonProfiles: {
          omsagent: { enabled: true, config: { logAnalyticsWorkspaceResourceID: spec.workspace } },
        },
        networkProfile: { networkPlugin: "azure", networkPolicy: "calico" },
      },
      {
        sku: { name: "Base", tier: "Standard" },
        identity: spec.identity
          ? { type: "UserAssigned", userAssignedIdentities: { [spec.identity]: {} } }
          : { type: "SystemAssigned" },
        monthlyCost: vmMonthlyPrice(spec.vmSize, "Linux") * spec.nodes + 66,
        service: "Azure Kubernetes Service",
        costPattern: "weekday",
        ...opts,
      },
    );
  }

  containerRegistry(
    name: string,
    spec: { admin: boolean; sku: "Basic" | "Standard" | "Premium" },
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.ContainerRegistry/registries",
      name,
      {
        adminUserEnabled: spec.admin,
        publicNetworkAccess: "Enabled",
        loginServer: `${name}.azurecr.io`,
      },
      {
        sku: { name: spec.sku, tier: spec.sku },
        monthlyCost: spec.sku === "Premium" ? 46 : spec.sku === "Standard" ? 18.5 : 4.6,
        service: "Container Registry",
        ...opts,
      },
    );
  }

  identity(name: string, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.ManagedIdentity/userAssignedIdentities",
      name,
      {},
      { service: "Managed Identity", ...opts },
    );
  }

  /** The billing link of a customer directory (Microsoft Entra External ID). */
  externalTenant(name: string, tenantId: string, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.AzureActiveDirectory/ciamDirectories",
      name,
      { tenantId, domainName: name },
      { sku: { name: "Standard", tier: "A0" }, service: "Microsoft Entra External ID", ...opts },
    );
  }

  privateEndpoint(
    name: string,
    subnet: string,
    target: string,
    groupId: string,
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Network/privateEndpoints",
      name,
      {
        subnet: { id: subnet },
        privateLinkServiceConnections: [
          {
            name: `${name}-conn`,
            properties: {
              privateLinkServiceId: target,
              groupIds: [groupId],
              privateLinkServiceConnectionState: { status: "Approved" },
            },
          },
        ],
      },
      { monthlyCost: 6.6, service: "Virtual Network", ...opts },
    );
  }

  redis(
    name: string,
    sku: { name: string; family: string; capacity: number },
    monthlyCost: number,
    opts: ResourceOptions = {},
  ): string {
    return this.add(
      "Microsoft.Cache/Redis",
      name,
      { sku, enableNonSslPort: false, minimumTlsVersion: "1.2", redisVersion: "6.0" },
      { monthlyCost, service: "Redis Cache", ...opts },
    );
  }

  serviceBus(name: string, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.ServiceBus/namespaces",
      name,
      { minimumTlsVersion: "1.2", disableLocalAuth: true },
      {
        sku: { name: "Standard", tier: "Standard" },
        monthlyCost: 9.2,
        service: "Service Bus",
        costPattern: "usage",
        ...opts,
      },
    );
  }

  loadBalancer(name: string, publicIp: string, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.Network/loadBalancers",
      name,
      {
        frontendIPConfigurations: [
          { name: "frontend", properties: { publicIPAddress: { id: publicIp } } },
        ],
      },
      {
        sku: { name: "Standard", tier: "Regional" },
        monthlyCost: 18.3,
        service: "Load Balancer",
        ...opts,
      },
    );
  }

  appGateway(name: string, publicIp: string, subnet: string, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.Network/applicationGateways",
      name,
      {
        sku: { name: "WAF_v2", tier: "WAF_v2" },
        frontendIPConfigurations: [
          { name: "appGwPublicFrontendIp", properties: { publicIPAddress: { id: publicIp } } },
        ],
        gatewayIPConfigurations: [
          { name: "appGatewayIpConfig", properties: { subnet: { id: subnet } } },
        ],
        webApplicationFirewallConfiguration: { enabled: true, firewallMode: "Prevention" },
      },
      { monthlyCost: 292, service: "Application Gateway", ...opts },
    );
  }

  postgres(name: string, skuName: string, monthlyCost: number, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.DBforPostgreSQL/flexibleServers",
      name,
      {
        version: "16",
        storage: { storageSizeGB: 128 },
        backup: { backupRetentionDays: 7, geoRedundantBackup: "Disabled" },
        network: { publicNetworkAccess: "Enabled" },
        highAvailability: { mode: "Disabled" },
      },
      {
        sku: { name: skuName, tier: "GeneralPurpose" },
        monthlyCost,
        service: "Azure Database for PostgreSQL",
        ...opts,
      },
    );
  }

  recoveryVault(name: string, monthlyCost: number, opts: ResourceOptions = {}): string {
    return this.add(
      "Microsoft.RecoveryServices/vaults",
      name,
      { publicNetworkAccess: "Enabled" },
      {
        sku: { name: "RS0", tier: "Standard" },
        monthlyCost,
        service: "Backup",
        costPattern: "growth",
        ...opts,
      },
    );
  }
}
