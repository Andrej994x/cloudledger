import { ResourceGroup } from "./builder";
import { stableUuid } from "./prng";

/**
 * The synthetic demo estate: three fictional clients, six Azure subscriptions and ~130
 * resources. Every company, person, domain and identifier here is fictional; e-mail domains
 * use the reserved `.example` TLD and IP ranges come from documentation blocks (RFC 5737).
 *
 * Misconfigurations are placed deliberately so that the REAL security and recommendation
 * engines produce realistic findings — nothing in the demo is a hard-coded finding.
 */

export interface DemoSubscriptionSpec {
  key: string;
  externalId: string;
  name: string;
  groups: ResourceGroup[];
}

export interface DemoProjectSpec {
  key: string;
  name: string;
  description: string;
  owner: string;
  color: string;
}

export interface DemoClientSpec {
  key: string;
  name: string;
  description: string;
  industry: string;
  color: string;
  currency: string;
  website: string;
  contactName: string;
  contactEmail: string;
  tags: string[];
  tenantId: string;
  tenantName: string;
  connectionName: string;
  projects: DemoProjectSpec[];
  subscriptions: DemoSubscriptionSpec[];
}

const sub = (key: string) => stableUuid(`subscription:${key}`);

function northstar(): DemoClientSpec {
  const prodSub = sub("northstar-prod");
  const npSub = sub("northstar-nonprod");
  const loc = "westeurope";
  const owner = "platform-team@northstar.example";

  // ---- Production
  const portal = new ResourceGroup(prodSub, "rg-portal-prod", loc, {
    Environment: "production",
    Project: "customer-portal",
    Owner: owner,
    CostCenter: "CC-1001",
  });
  const nsgApp = portal.nsg("nsg-app-prod", [
    { name: "allow-https-inbound", priority: 100, port: "443", source: "Internet" },
    { name: "allow-lb-probe", priority: 110, port: "*", source: "AzureLoadBalancer" },
  ]);
  const vnet = portal.vnet("vnet-portal-prod", "10.10.0.0/16", [
    { name: "snet-app", prefix: "10.10.1.0/24", nsg: nsgApp },
    { name: "snet-aks", prefix: "10.10.16.0/20" },
    { name: "snet-data", prefix: "10.10.2.0/24" },
    { name: "snet-pe", prefix: "10.10.3.0/24" },
  ]);
  const idApi = portal.identity("id-portal-api");
  const law = portal.logAnalytics("log-northstar-prod", 178);
  portal.containerRegistry("crnorthstarprod", { admin: false, sku: "Premium" });
  portal.aks(
    "aks-portal-prod",
    { subnet: vnet.subnet("snet-aks"), workspace: law, nodes: 3, vmSize: "Standard_D8s_v5" },
    { metrics: { cpu: 52, memory: 64 } },
  );
  const plan = portal.plan(
    "asp-portal-prod",
    { name: "P1v3", tier: "PremiumV3", capacity: 2 },
    230,
    {
      metrics: { cpu: 46, memory: 58 },
    },
  );
  const api = portal.site(
    "app-portal-api",
    plan,
    { identity: idApi, vnetSubnet: vnet.subnet("snet-app"), runtime: "DOTNETCORE|8.0" },
    { metrics: { requests: 182_000, errorRate: 0.4, responseMs: 180 } },
  );
  portal.site(
    "app-portal-web",
    plan,
    {},
    { metrics: { requests: 96_000, errorRate: 0.2, responseMs: 120 } },
  );
  portal.appInsights("appi-portal-prod", law, api);
  const kv = portal.keyVault("kv-northstar-prod", { purgeProtection: true, defaultAction: "Deny" });
  portal.privateEndpoint("pe-kv-northstar-prod", vnet.subnet("snet-pe"), kv, "vault");
  const sql = portal.sqlServer("sql-northstar-prod", {
    firewall: [{ name: "AllowAllWindowsAzureIps", start: "0.0.0.0", end: "0.0.0.0" }],
  });
  portal.sqlDatabase(sql, "sqldb-portal", { name: "S3", tier: "Standard" }, 130, {
    metrics: { dtu: 38, storagePct: 41 },
  });
  portal.privateEndpoint("pe-sql-northstar-prod", vnet.subnet("snet-pe"), sql, "sqlServer");
  portal.storage("stnorthstarportal", {}, { monthlyCost: 46 });
  portal.redis("redis-portal-prod", { name: "Standard", family: "C", capacity: 1 }, 85, {
    metrics: { cpu: 18, memory: 41 },
  });

  portal.externalTenant("northstar-customers.example", stableUuid("tenant:northstar-customers"));

  const data = new ResourceGroup(prodSub, "rg-data-prod", loc, {
    Environment: "production",
    Project: "data-platform",
    Owner: "data-team@northstar.example",
    CostCenter: "CC-1002",
  });
  data.vm(
    "vm-etl-01",
    {
      size: "Standard_D4s_v5",
      os: "Linux",
      subnet: vnet.subnet("snet-data"),
      dataDisksGb: [512],
      backup: true,
    },
    { metrics: { cpu: 61, memory: 70 } },
  );
  data.vm(
    "vm-etl-02",
    {
      size: "Standard_D4s_v5",
      os: "Linux",
      subnet: vnet.subnet("snet-data"),
      dataDisksGb: [256],
      backup: true,
    },
    { metrics: { cpu: 3, memory: 22 } },
  );
  data.storage("stnsdatalake", { hns: true, sku: "Standard_ZRS" }, { monthlyCost: 142 });
  data.recoveryVault("rsv-northstar-prod", 38);

  // ---- Non-production
  const staging = new ResourceGroup(npSub, "rg-portal-staging", loc, {
    Environment: "staging",
    Project: "customer-portal",
    Owner: owner,
    CostCenter: "CC-1001",
  });
  const stgPlan = staging.plan("asp-portal-staging", { name: "S1", tier: "Standard" }, 64, {
    metrics: { cpu: 22, memory: 35 },
  });
  staging.site(
    "app-portal-api-stg",
    stgPlan,
    {},
    { metrics: { requests: 4_200, errorRate: 1.1, responseMs: 210 } },
  );
  const stgSql = staging.sqlServer("sql-northstar-stg", { firewall: [], diagnostics: 0 });
  staging.sqlDatabase(stgSql, "sqldb-portal-stg", { name: "S0", tier: "Standard" }, 13, {
    metrics: { dtu: 12, storagePct: 18 },
  });
  staging.storage("stnorthstarstg", { minTls: "TLS1_0" }, { monthlyCost: 9 });

  const dev = new ResourceGroup(npSub, "rg-portal-dev", loc, {
    Environment: "development",
    Project: "customer-portal",
    Owner: owner,
    CostCenter: "CC-1001",
  });
  const devLaw = dev.logAnalytics("log-northstar-nonprod", 34);
  const devPlan = dev.plan("asp-portal-dev", { name: "B1", tier: "Basic" }, 12, {
    metrics: { cpu: 9, memory: 31 },
  });
  const devApp = dev.site(
    "app-portal-dev",
    devPlan,
    { httpsOnly: false, ftps: "AllAllowed" },
    { metrics: { requests: 900, errorRate: 2.3, responseMs: 260 } },
  );
  dev.appInsights("appi-portal-dev", devLaw, devApp);

  const sandbox = new ResourceGroup(npSub, "rg-sandbox", loc, { CostCenter: "CC-1001" });
  const nsgSandbox = sandbox.nsg("nsg-sandbox", [
    { name: "allow-rdp", priority: 100, port: "3389", source: "*" },
  ]);
  const vnetSandbox = sandbox.vnet("vnet-sandbox", "10.20.0.0/16", [
    { name: "snet-default", prefix: "10.20.0.0/24", nsg: nsgSandbox },
  ]);
  sandbox.vm(
    "vm-dev-jumpbox",
    {
      size: "Standard_B2ms",
      os: "Windows",
      subnet: vnetSandbox.subnet("snet-default"),
      publicIp: true,
    },
    { tags: { Owner: "m.keller@northstar.example" }, metrics: { cpu: 7, memory: 46 } },
  );
  sandbox.vm(
    "vm-test-runner",
    {
      size: "Standard_D2s_v5",
      os: "Linux",
      subnet: vnetSandbox.subnet("snet-default"),
      power: "stopped",
    },
    { health: "unknown" },
  );
  sandbox.disk("disk-old-build-agent", 256, "Premium_LRS", null, { createdDaysAgo: 120 });
  sandbox.publicIp("pip-legacy-gateway", null, { createdDaysAgo: 140 });

  return {
    key: "northstar",
    name: "Northstar Technologies",
    description: "B2B SaaS provider running its customer portal and data platform on Azure.",
    industry: "Software",
    color: "#257de0",
    currency: "EUR",
    website: "https://northstar.example",
    contactName: "Lena Hoffmann",
    contactEmail: "it@northstar.example",
    tags: ["saas", "managed-services"],
    tenantId: stableUuid("tenant:northstar"),
    tenantName: "Northstar Technologies GmbH",
    connectionName: "Northstar Azure tenant",
    projects: [
      {
        key: "customer-portal",
        name: "Customer Portal",
        description: "Customer-facing web portal and API.",
        owner: "Platform team",
        color: "#257de0",
      },
      {
        key: "data-platform",
        name: "Data Platform",
        description: "Nightly ETL and analytics data lake.",
        owner: "Data team",
        color: "#6a4ce2",
      },
    ],
    subscriptions: [
      {
        key: "northstar-prod",
        externalId: prodSub,
        name: "Northstar Production",
        groups: [portal, data],
      },
      {
        key: "northstar-nonprod",
        externalId: npSub,
        name: "Northstar Non-Production",
        groups: [staging, dev, sandbox],
      },
    ],
  };
}

function meridian(): DemoClientSpec {
  const prodSub = sub("meridian-prod");
  const dtSub = sub("meridian-devtest");
  const loc = "germanywestcentral";
  const owner = "ecommerce-team@meridian.example";

  const store = new ResourceGroup(prodSub, "rg-storefront-prod", loc, {
    Environment: "production",
    Project: "storefront",
    Owner: owner,
    CostCenter: "MC-200",
  });
  const vnet = store.vnet("vnet-storefront-prod", "10.30.0.0/16", [
    { name: "snet-agw", prefix: "10.30.0.0/24" },
    { name: "snet-app", prefix: "10.30.1.0/24" },
    { name: "snet-pe", prefix: "10.30.2.0/24" },
  ]);
  const agwId = store.id("Microsoft.Network/applicationGateways", "agw-storefront-prod");
  const agwPip = store.publicIp(
    "pip-agw-storefront",
    `${agwId}/frontendIPConfigurations/appGwPublicFrontendIp`,
  );
  store.appGateway("agw-storefront-prod", agwPip, vnet.subnet("snet-agw"), {
    metrics: { requests: 1_150_000, errorRate: 0.5, responseMs: 95 },
  });
  const plan = store.plan(
    "asp-storefront-prod",
    { name: "P2v3", tier: "PremiumV3", capacity: 2 },
    460,
    {
      metrics: { cpu: 58, memory: 61 },
    },
  );
  store.site(
    "app-storefront-web",
    plan,
    { vnetSubnet: vnet.subnet("snet-app") },
    { metrics: { requests: 420_000, errorRate: 0.6, responseMs: 240 } },
  );
  const api = store.site(
    "app-storefront-api",
    plan,
    { vnetSubnet: vnet.subnet("snet-app"), runtime: "JAVA|21-java21" },
    { metrics: { requests: 610_000, errorRate: 0.9, responseMs: 160 } },
  );
  const consumption = store.plan("asp-order-events", { name: "Y1", tier: "Dynamic" }, 0);
  store.site(
    "func-order-events",
    consumption,
    { kind: "functionapp,linux", runtime: "PYTHON|3.12" },
    {
      monthlyCost: 22,
      costPattern: "usage",
      createdDaysAgo: 20,
      metrics: { requests: 250_000, errorRate: 0.3, responseMs: 70 },
    },
  );
  const law = store.logAnalytics("log-meridian-prod", 152);
  store.appInsights("appi-storefront-prod", law, api);
  const sql = store.sqlServer("sql-meridian-prod", {
    firewall: [
      { name: "AllowAllWindowsAzureIps", start: "0.0.0.0", end: "0.0.0.0" },
      { name: "temp-vendor-access", start: "0.0.0.0", end: "255.255.255.255" },
    ],
  });
  store.sqlDatabase(sql, "sqldb-orders", { name: "P1", tier: "Premium" }, 430, {
    metrics: { dtu: 55, storagePct: 62 },
  });
  store.sqlDatabase(sql, "sqldb-catalog", { name: "S2", tier: "Standard" }, 65, {
    metrics: { dtu: 31, storagePct: 37 },
  });
  store.storage(
    "stmeridianassets",
    { publicBlob: true, defaultAction: "Allow" },
    { monthlyCost: 88 },
  );
  const kv = store.keyVault("kv-meridian-prod", { purgeProtection: false, defaultAction: "Deny" });
  store.privateEndpoint("pe-kv-meridian-prod", vnet.subnet("snet-pe"), kv, "vault");
  store.serviceBus("sbns-meridian-orders");
  store.redis("redis-storefront-prod", { name: "Standard", family: "C", capacity: 2 }, 170, {
    metrics: { cpu: 24, memory: 55 },
  });

  // Linked to the subscription, but not connected to Microsoft Graph.
  store.externalTenant("meridian-shoppers.example", stableUuid("tenant:meridian-shoppers"));

  const orders = new ResourceGroup(prodSub, "rg-orders-prod", loc, {
    Environment: "production",
    Project: "order-processing",
    Owner: owner,
    CostCenter: "MC-210",
  });
  const nsgAks = orders.nsg("nsg-orders-aks", [
    { name: "allow-lb", priority: 100, port: "443", source: "AzureLoadBalancer" },
  ]);
  const ordersVnet = orders.vnet("vnet-orders-prod", "10.31.0.0/16", [
    { name: "snet-aks", prefix: "10.31.0.0/20", nsg: nsgAks },
  ]);
  const idAks = orders.identity("id-orders-aks");
  orders.aks(
    "aks-orders-prod",
    {
      subnet: ordersVnet.subnet("snet-aks"),
      workspace: law,
      nodes: 4,
      vmSize: "Standard_D4s_v5",
      privateCluster: true,
      identity: idAks,
    },
    { metrics: { cpu: 44, memory: 57 } },
  );
  orders.containerRegistry("crmeridian", { admin: true, sku: "Standard" });

  const test = new ResourceGroup(dtSub, "rg-storefront-test", loc, {
    Environment: "testing",
    Project: "storefront",
    Owner: "qa-team@meridian.example",
    CostCenter: "MC-290",
  });
  const testPlan = test.plan("asp-storefront-test", { name: "S2", tier: "Standard" }, 128, {
    metrics: { cpu: 6, memory: 24 },
  });
  test.site(
    "app-storefront-test",
    testPlan,
    {},
    { metrics: { requests: 2_100, errorRate: 1.6, responseMs: 280 } },
  );
  const testSql = test.sqlServer("sql-meridian-test", { firewall: [] });
  test.sqlDatabase(testSql, "sqldb-storefront-test", { name: "S0", tier: "Standard" }, 13, {
    metrics: { dtu: 9, storagePct: 22 },
  });
  test.storage("stmeridiantest", {}, { monthlyCost: 6 });

  const mdev = new ResourceGroup(dtSub, "rg-storefront-dev", loc, {
    Environment: "development",
    Project: "storefront",
    Owner: owner,
    CostCenter: "MC-290",
  });
  const devPlan = mdev.plan("asp-storefront-dev", { name: "B1", tier: "Basic" }, 12, {
    metrics: { cpu: 11, memory: 29 },
  });
  mdev.site(
    "app-storefront-dev",
    devPlan,
    {},
    { metrics: { requests: 700, errorRate: 3.1, responseMs: 300 } },
  );
  const nsgBuild = mdev.nsg("nsg-build", [
    { name: "deny-all-inbound", priority: 4000, port: "*", source: "*", access: "Deny" },
  ]);
  const devVnet = mdev.vnet("vnet-devtest", "10.32.0.0/16", [
    { name: "snet-build", prefix: "10.32.0.0/24", nsg: nsgBuild },
  ]);
  mdev.vm(
    "vm-build-agent-01",
    {
      size: "Standard_D2s_v5",
      os: "Linux",
      subnet: devVnet.subnet("snet-build"),
      dataDisksGb: [128],
    },
    { metrics: { cpu: 35, memory: 48 } },
  );

  return {
    key: "meridian",
    name: "Meridian Commerce",
    description:
      "Online retailer with a high-traffic storefront and event-driven order processing.",
    industry: "Retail & e-commerce",
    color: "#f47230",
    currency: "EUR",
    website: "https://meridian-commerce.example",
    contactName: "Jana Kovač",
    contactEmail: "cloud@meridian-commerce.example",
    tags: ["e-commerce", "24x7"],
    tenantId: stableUuid("tenant:meridian"),
    tenantName: "Meridian Commerce AG",
    connectionName: "Meridian Commerce tenant",
    projects: [
      {
        key: "storefront",
        name: "Storefront",
        description: "Web shop, product catalogue and checkout.",
        owner: "E-commerce team",
        color: "#f47230",
      },
      {
        key: "order-processing",
        name: "Order Processing",
        description: "Order events, fulfilment and payments integration.",
        owner: "E-commerce team",
        color: "#00b894",
      },
    ],
    subscriptions: [
      {
        key: "meridian-prod",
        externalId: prodSub,
        name: "Meridian Commerce Production",
        groups: [store, orders],
      },
      {
        key: "meridian-devtest",
        externalId: dtSub,
        name: "Meridian Commerce Dev/Test",
        groups: [test, mdev],
      },
    ],
  };
}

function horizon(): DemoClientSpec {
  const hostSub = sub("horizon-hosting");
  const intSub = sub("horizon-internal");
  const loc = "eastus";
  const owner = "ops@horizon-digital.example";

  const web = new ResourceGroup(hostSub, "rg-web-hosting", loc, {
    Environment: "production",
    Project: "client-websites",
    Owner: owner,
  });
  const nsgWeb = web.nsg("nsg-web", [
    { name: "allow-http", priority: 100, port: "80", source: "Internet" },
    { name: "allow-https", priority: 110, port: "443", source: "Internet" },
    { name: "allow-ssh-any", priority: 120, port: "22", source: "*" },
  ]);
  const vnet = web.vnet("vnet-hosting", "10.50.0.0/16", [
    { name: "snet-web", prefix: "10.50.1.0/24", nsg: nsgWeb },
    { name: "snet-db", prefix: "10.50.2.0/24" },
  ]);
  const lbId = web.id("Microsoft.Network/loadBalancers", "lb-web");
  const lbPip = web.publicIp("pip-lb-web", `${lbId}/frontendIPConfigurations/frontend`);
  web.loadBalancer("lb-web", lbPip);
  web.vm(
    "vm-web-01",
    { size: "Standard_B2ms", os: "Linux", subnet: vnet.subnet("snet-web"), backup: true },
    { metrics: { cpu: 41, memory: 63 } },
  );
  web.vm(
    "vm-web-02",
    { size: "Standard_B2ms", os: "Linux", subnet: vnet.subnet("snet-web"), backup: true },
    { metrics: { cpu: 48, memory: 71 }, health: "warning" },
  );
  web.vm(
    "vm-web-03",
    { size: "Standard_B2ms", os: "Linux", subnet: vnet.subnet("snet-web") },
    { metrics: { cpu: 37, memory: 59 }, createdDaysAgo: 34 },
  );
  web.vm(
    "vm-temp-migration",
    { size: "Standard_B4ms", os: "Linux", subnet: vnet.subnet("snet-web") },
    { createdDaysAgo: 30, deletedDaysAgo: 7, metrics: { cpu: 22, memory: 35 } },
  );
  web.postgres("psql-horizon-sites", "Standard_D2ds_v4", 131, {
    metrics: { cpu: 28, storagePct: 55 },
  });
  web.storage("sthorizonmedia", { httpsOnly: false }, { monthlyCost: 38 });
  web.keyVault("kv-horizon-hosting", { purgeProtection: true, defaultAction: "Allow" });
  web.logAnalytics("log-horizon", 41);

  const internal = new ResourceGroup(intSub, "rg-internal-tools", loc, {
    Project: "internal-tools",
  });
  const plan = internal.plan("asp-internal", { name: "B2", tier: "Basic" }, 26, {
    metrics: { cpu: 17, memory: 44 },
    tags: { Owner: "it@horizon-digital.example" },
  });
  internal.site(
    "app-intranet",
    plan,
    { identity: "None" },
    { metrics: { requests: 3_800, errorRate: 0.7, responseMs: 210 } },
  );
  internal.site(
    "app-timesheets",
    plan,
    {},
    {
      tags: { Owner: "it@horizon-digital.example" },
      metrics: { requests: 2_900, errorRate: 0.4, responseMs: 190 },
    },
  );
  const sql = internal.sqlServer("sql-horizon-internal", {
    firewall: [{ name: "office", start: "203.0.113.0", end: "203.0.113.255" }],
    minTls: "1.1",
  });
  internal.sqlDatabase(sql, "sqldb-timesheets", { name: "S1", tier: "Standard" }, 30, {
    metrics: { dtu: 14, storagePct: 9 },
  });
  internal.storage("sthorizoninternal", { minTls: "TLS1_1" }, { monthlyCost: 7 });
  const intVnet = internal.vnet("vnet-internal", "10.60.0.0/16", [
    { name: "snet-servers", prefix: "10.60.1.0/24" },
  ]);
  internal.vm(
    "vm-legacy-crm",
    {
      size: "Standard_B4ms",
      os: "Windows",
      subnet: intVnet.subnet("snet-servers"),
      power: "deallocated",
    },
    { createdDaysAgo: 400 },
  );

  return {
    key: "horizon",
    name: "Horizon Digital",
    description: "Digital agency hosting client websites and running internal business tools.",
    industry: "Marketing & digital agency",
    color: "#00b894",
    currency: "USD",
    website: "https://horizon-digital.example",
    contactName: "Sam Okafor",
    contactEmail: "ops@horizon-digital.example",
    tags: ["agency", "hosting"],
    tenantId: stableUuid("tenant:horizon"),
    tenantName: "Horizon Digital LLC",
    connectionName: "Horizon Digital tenant",
    projects: [
      {
        key: "client-websites",
        name: "Client Websites",
        description: "Shared hosting for agency client websites.",
        owner: "Operations",
        color: "#00b894",
      },
      {
        key: "internal-tools",
        name: "Internal Tools",
        description: "Intranet, timesheets and the legacy CRM.",
        owner: "Internal IT",
        color: "#f2a600",
      },
    ],
    subscriptions: [
      {
        key: "horizon-hosting",
        externalId: hostSub,
        name: "Horizon Digital Hosting",
        groups: [web],
      },
      {
        key: "horizon-internal",
        externalId: intSub,
        name: "Horizon Digital Internal",
        groups: [internal],
      },
    ],
  };
}

export function demoEstate(): DemoClientSpec[] {
  return [northstar(), meridian(), horizon()];
}
