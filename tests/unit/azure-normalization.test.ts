import { describe, expect, it } from "vitest";
import {
  armKey,
  extractAzureRelationships,
  normalizeAzureResource,
  parentArmId,
  parseArmId,
  type ArmResource,
} from "@/lib/cloud/normalization/azure";
import { categorize, portalUrl, typeLabel } from "@/lib/domain/resource-types";
import { evaluateResources } from "@/lib/domain/security-rules";
import { resource } from "./factories";

const SUB = "11111111-2222-3333-4444-555555555555";
const rg = `/subscriptions/${SUB}/resourceGroups/rg-web`;
const id = (type: string, name: string) => `${rg}/providers/${type}/${name}`;

describe("ARM ids", () => {
  it("parses top-level and child resources", () => {
    expect(parseArmId(id("Microsoft.Compute/virtualMachines", "vm1"))).toEqual({
      subscriptionId: SUB,
      resourceGroup: "rg-web",
      providerNamespace: "Microsoft.Compute",
      type: "microsoft.compute/virtualmachines",
      name: "vm1",
    });
    const db = `${id("Microsoft.Sql/servers", "sql1")}/databases/db1`;
    expect(parseArmId(db)?.type).toBe("microsoft.sql/servers/databases");
    expect(parentArmId(db)).toBe(id("Microsoft.Sql/servers", "sql1"));
    expect(parentArmId(id("Microsoft.Sql/servers", "sql1"))).toBeNull();
    expect(parseArmId("not-an-id")).toBeNull();
    expect(armKey(`${db.toUpperCase()}/`)).toBe(db.toLowerCase());
  });
});

describe("normalizeAzureResource", () => {
  it("normalizes a VM, strips secrets and records power state", () => {
    const [vm] = normalizeAzureResource({
      id: id("Microsoft.Compute/virtualMachines", "vm1"),
      name: "vm1",
      type: "Microsoft.Compute/virtualMachines",
      location: "WestEurope",
      tags: { owner: "ops", "hidden-title": "x" },
      properties: {
        hardwareProfile: { vmSize: "Standard_B2s" },
        osProfile: { adminUsername: "azureuser", adminPassword: "should-never-be-stored" },
        provisioningState: "Succeeded",
        extended: { instanceView: { powerState: { code: "PowerState/running" } } },
      },
    });
    expect(vm).toMatchObject({
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      region: "westeurope",
      resourceGroup: "rg-web",
      sku: "Standard_B2s",
      status: "PowerState/running",
      tags: { owner: "ops" },
      subscriptionExternalId: SUB,
    });
    expect(JSON.stringify(vm!.properties)).not.toContain("should-never-be-stored");
  });

  it("emits subnets as derived resources and marks unassociated public IPs explicitly", () => {
    const vnet = normalizeAzureResource({
      id: id("Microsoft.Network/virtualNetworks", "vnet1"),
      name: "vnet1",
      type: "Microsoft.Network/virtualNetworks",
      properties: {
        subnets: [
          {
            id: `${id("Microsoft.Network/virtualNetworks", "vnet1")}/subnets/app`,
            name: "app",
            type: "x",
            properties: { addressPrefix: "10.0.1.0/24" },
          },
        ],
      },
    });
    expect(vnet).toHaveLength(2);
    expect(vnet[1]).toMatchObject({
      name: "app",
      providerType: "microsoft.network/virtualnetworks/subnets",
      derived: true,
      category: "networking",
    });
    const [pip] = normalizeAzureResource({
      id: id("Microsoft.Network/publicIPAddresses", "pip1"),
      name: "pip1",
      type: "Microsoft.Network/publicIPAddresses",
      properties: {},
    });
    // F-07: a property Azure did not return is not recorded with a default meaning.
    expect(pip!.properties).not.toHaveProperty("ipConfiguration");
    const [site] = normalizeAzureResource({
      id: id("Microsoft.Web/sites", "app1"),
      name: "app1",
      type: "Microsoft.Web/sites",
      properties: {},
    });
    expect(site!.properties).not.toHaveProperty("identity");
    const [withIdentity] = normalizeAzureResource({
      id: id("Microsoft.Web/sites", "app2"),
      name: "app2",
      type: "Microsoft.Web/sites",
      identity: { type: "None" },
      properties: {},
    });
    expect(withIdentity!.properties).toHaveProperty("identity.type", "None");
    // An identity object without a type is not turned into "None" (B4).
    const [untyped] = normalizeAzureResource({
      id: id("Microsoft.Web/sites", "app3"),
      name: "app3",
      type: "Microsoft.Web/sites",
      identity: { userAssignedIdentities: null },
      properties: {},
    });
    expect(untyped!.properties).toHaveProperty("identity");
    expect(untyped!.properties).not.toHaveProperty("identity.type");
    const evaluation = evaluateResources(
      [{ ...resource({ providerType: "microsoft.web/sites" }), properties: untyped!.properties }],
      [],
    ).find((e) => e.rule.id === "app.no_managed_identity");
    expect(evaluation?.outcome.result).toBe("unknown");
  });

  it("has a stable configuration hash", () => {
    const a: ArmResource = {
      id: id("Microsoft.Storage/storageAccounts", "st1"),
      name: "st1",
      type: "Microsoft.Storage/storageAccounts",
      properties: { a: 1, b: { c: 2 } },
    };
    const b: ArmResource = { ...a, properties: { b: { c: 2 }, a: 1, etag: "changes-every-time" } };
    expect(normalizeAzureResource(a)[0]!.configHash).toBe(normalizeAzureResource(b)[0]!.configHash);
  });
});

describe("extractAzureRelationships", () => {
  const vmId = id("Microsoft.Compute/virtualMachines", "vm1");
  const nicId = id("Microsoft.Network/networkInterfaces", "nic1");
  const subnetId = `${id("Microsoft.Network/virtualNetworks", "vnet1")}/subnets/app`;
  const nsgId = id("Microsoft.Network/networkSecurityGroups", "nsg1");
  const pipId = id("Microsoft.Network/publicIPAddresses", "pip1");

  it("derives verified VM, NIC, subnet, NSG and public IP links from configuration", () => {
    const vm = extractAzureRelationships({
      id: vmId,
      name: "vm1",
      type: "Microsoft.Compute/virtualMachines",
      properties: {
        networkProfile: { networkInterfaces: [{ id: nicId }] },
        storageProfile: {
          osDisk: { managedDisk: { id: id("Microsoft.Compute/disks", "os") } },
          dataDisks: [{ managedDisk: { id: id("Microsoft.Compute/disks", "data") } }],
        },
      },
    });
    expect(
      vm.map((r) => [
        r.type,
        r.sourceExternalId.split("/").pop(),
        r.targetExternalId.split("/").pop(),
      ]),
    ).toEqual([
      ["attached_to", "nic1", "vm1"],
      ["attached_to", "os", "vm1"],
      ["attached_to", "data", "vm1"],
    ]);
    const nic = extractAzureRelationships({
      id: nicId,
      name: "nic1",
      type: "Microsoft.Network/networkInterfaces",
      properties: {
        ipConfigurations: [
          { properties: { subnet: { id: subnetId }, publicIPAddress: { id: pipId } } },
        ],
        networkSecurityGroup: { id: nsgId },
        virtualMachine: { id: vmId },
      },
    });
    expect(nic.map((r) => r.type).sort()).toEqual([
      "attached_to",
      "attached_to",
      "member_of",
      "secured_by",
    ]);
    expect(nic.every((r) => r.origin === "verified")).toBe(true);
  });

  it("links App Service, SQL database, private endpoint and App Insights", () => {
    const planId = id("Microsoft.Web/serverFarms", "plan1");
    const app = extractAzureRelationships({
      id: id("Microsoft.Web/sites", "app1"),
      name: "app1",
      type: "Microsoft.Web/sites",
      properties: { serverFarmId: planId },
    });
    expect(app[0]).toMatchObject({ type: "hosted_on", targetExternalId: planId });
    const db = extractAzureRelationships({
      id: `${id("Microsoft.Sql/servers", "sql1")}/databases/db1`,
      name: "db1",
      type: "Microsoft.Sql/servers/databases",
    });
    expect(db[0]).toMatchObject({
      type: "member_of",
      targetExternalId: id("Microsoft.Sql/servers", "sql1"),
    });
    const pe = extractAzureRelationships({
      id: id("Microsoft.Network/privateEndpoints", "pe1"),
      name: "pe1",
      type: "Microsoft.Network/privateEndpoints",
      properties: {
        privateLinkServiceConnections: [
          { properties: { privateLinkServiceId: id("Microsoft.Sql/servers", "sql1") } },
        ],
        subnet: { id: subnetId },
      },
    });
    expect(pe.map((r) => r.type).sort()).toEqual(["member_of", "private_link"]);
    const ai = extractAzureRelationships({
      id: id("Microsoft.Insights/components", "ai1"),
      name: "ai1",
      type: "Microsoft.Insights/components",
      tags: { [`hidden-link:${id("Microsoft.Web/sites", "app1")}`]: "Resource" },
    });
    expect(ai[0]).toMatchObject({ type: "monitors", origin: "inferred" });
  });

  it("ignores non-ARM references and self links", () => {
    const rels = extractAzureRelationships({
      id: vmId,
      name: "vm1",
      type: "Microsoft.Compute/virtualMachines",
      properties: {
        networkProfile: { networkInterfaces: [{ id: "javascript:alert(1)" }, { id: vmId }] },
      },
    });
    expect(rels).toEqual([]);
  });
});

describe("resource types", () => {
  it("categorizes known types and falls back by namespace", () => {
    expect(categorize("azure", "Microsoft.Compute/virtualMachines")).toBe("compute");
    expect(categorize("azure", "microsoft.servicebus/namespaces/queues")).toBe("messaging");
    expect(categorize("azure", "Contoso.Custom/widgets")).toBe("other");
    expect(typeLabel("Contoso.Custom/fancyWidgets")).toBe("Fancy Widgets");
  });

  it("only builds portal links for well-formed ARM ids", () => {
    expect(portalUrl("azure", id("Microsoft.Compute/virtualMachines", "vm1"), SUB)).toBe(
      `https://portal.azure.com/#@${SUB}/resource${id("Microsoft.Compute/virtualMachines", "vm1")}`,
    );
    expect(portalUrl("azure", "https://evil.example/x")).toBeNull();
    expect(portalUrl("aws", id("x/y", "z"))).toBeNull();
  });
});
