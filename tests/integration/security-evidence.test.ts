import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser } from "./helpers";
import { rg, ScriptedReader, setSubscription, sqlServer, TENANT, vm } from "./scripted-reader";

/**
 * B4 regression tests through the real worker (F-15, F-11, F-19): the configuration evidence
 * Resource Graph does not return is collected read-only and decides the checks; a failed read
 * leaves them unknown (no finding created or resolved) and the security stage partial.
 */

const site = (name: string): ArmResource => ({
  id: `${rg("rg-web")}/providers/Microsoft.Web/sites/${name}`,
  name,
  type: "Microsoft.Web/sites",
  location: "westeurope",
  resourceGroup: "rg-web",
  subscriptionId: sqlServer().subscriptionId,
  tags: {},
  // What Resource Graph returns: siteConfig without the TLS/FTP settings.
  properties: { httpsOnly: true, siteConfig: { minTlsVersion: null, ftpsState: null } },
});

const vault = (name: string): ArmResource => ({
  id: `${rg("rg-sec")}/providers/Microsoft.KeyVault/vaults/${name}`,
  name,
  type: "Microsoft.KeyVault/vaults",
  location: "westeurope",
  resourceGroup: "rg-sec",
  subscriptionId: sqlServer().subscriptionId,
  tags: {},
  properties: {
    tenantId: TENANT,
    vaultUri: `https://${name}.vault.azure.net/`,
    enablePurgeProtection: true,
    publicNetworkAccess: "Disabled",
  },
});

describe("B4: security evidence through the worker", () => {
  const db = admin();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("sec-evidence"), "Security Evidence Org");
  });

  async function connection() {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: "Evidence",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    const sync = async () => {
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: conn.data.id,
          kind: "full",
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const findings = async () =>
      (
        await db
          .from("security_findings")
          .select("id, rule_id, status, evidence, resource_id")
          .eq("client_id", clientId)
          .eq("source", "cloudledger")
      ).data!;
    return { clientId, reader, sync, findings };
  }

  it("collects SQL firewall rules and auditing, App Service configuration and backup items (F-15)", async () => {
    const c = await connection();
    const server = {
      ...sqlServer(),
      properties: { publicNetworkAccess: "Enabled", minimalTlsVersion: "None" },
    };
    const app = site("app1");
    const protectedVm = vm("vm-protected");
    const bareVm = vm("vm-bare");
    c.reader.graph = [server, app, protectedVm, bareVm];
    c.reader.config.set(`${server.id}/firewallrules`.toLowerCase(), [
      {
        name: "AllowAll",
        properties: { startIpAddress: "0.0.0.0", endIpAddress: "255.255.255.255" },
      },
    ]);
    c.reader.config.set(`${server.id}/auditingsettings/default`.toLowerCase(), {
      properties: { state: "Disabled" },
    });
    c.reader.config.set(`${app.id}/config/web`.toLowerCase(), {
      properties: { minTlsVersion: "1.0", scmMinTlsVersion: "1.2", ftpsState: "AllAllowed" },
    });
    c.reader.backupItems = [
      { sourceResourceId: protectedVm.id.toLowerCase(), state: "ProtectionConfigured" },
    ];
    const outcome = await c.sync();
    expect(outcome.capabilityResults.security?.status).toBe("succeeded");
    const rules = (await c.findings()).map((f) => f.rule_id).sort();
    expect(rules).toEqual([
      "app.ftp_enabled",
      "app.min_tls",
      "monitoring.no_diagnostics",
      "sql.firewall_open_to_internet",
      "vm.no_backup",
    ]);
    // Only the unprotected VM is flagged; "None" TLS on Azure SQL is not a finding (F-11).
    const backup = (await c.findings()).find((f) => f.rule_id === "vm.no_backup")!;
    const { data: bare } = await db
      .from("resources")
      .select("id")
      .eq("client_id", c.clientId)
      .eq("name", "vm-bare")
      .single();
    expect(backup.resource_id).toBe(bare!.id);
    // Every evidence read was a configuration GET of an inventoried resource, including each
    // VM's own document for its network interfaces (CX-R2-01; these VMs list none).
    expect(c.reader.configCalls.sort()).toEqual(
      [
        `${server.id}/firewallRules`,
        `${server.id}/auditingSettings/default`,
        `${app.id}/config/web`,
        bareVm.id,
        protectedVm.id,
      ]
        .map((x) => x.toLowerCase())
        .sort(),
    );
  });

  it("leaves checks unknown, keeps findings and reports the stage partial when evidence cannot be read", async () => {
    const c = await connection();
    const kv = vault("kv1");
    const app = site("app2");
    c.reader.graph = [kv, app, vm("vm-x")];
    c.reader.config.set(
      `${kv.id}/providers/Microsoft.Insights/diagnosticSettings`.toLowerCase(),
      [],
    );
    c.reader.config.set(`${app.id}/config/web`.toLowerCase(), {
      properties: { minTlsVersion: "1.0", ftpsState: "FtpsOnly" },
    });
    await c.sync();
    const before = await c.findings();
    expect(before.map((f) => f.rule_id).sort()).toEqual([
      "app.min_tls",
      "monitoring.no_diagnostics",
      "vm.no_backup",
    ]);

    // Now every read is refused: nothing may be resolved or created from missing evidence.
    c.reader.config.set(
      `${kv.id}/providers/Microsoft.Insights/diagnosticSettings`.toLowerCase(),
      new AzureApiError(403, "AuthorizationFailed"),
    );
    c.reader.config.set(
      `${app.id}/config/web`.toLowerCase(),
      new AzureApiError(403, "AuthorizationFailed"),
    );
    c.reader.backupItems = new AzureApiError(403, "AuthorizationFailed");
    const outcome = await c.sync();
    expect(outcome.capabilityResults.security?.status).toBe("partial");
    expect(outcome.capabilityResults.security?.message).toMatch(
      /Diagnostic settings could not be read for 1 of 1 resource\(s\) \(HTTP 403 AuthorizationFailed\)/,
    );
    expect(outcome.capabilityResults.security?.message).toMatch(/App Service configuration/);
    expect(outcome.capabilityResults.security?.message).toMatch(/Azure Backup items/);
    const after = await c.findings();
    expect(after.map((f) => [f.rule_id, f.status]).sort()).toEqual(
      before.map((f) => [f.rule_id, "open"]).sort(),
    );

    // Readable again and compliant: resolved on evidence.
    c.reader.config.set(`${kv.id}/providers/Microsoft.Insights/diagnosticSettings`.toLowerCase(), [
      {
        name: "to-law",
        properties: {
          workspaceId:
            "/subscriptions/x/resourceGroups/y/providers/Microsoft.OperationalInsights/workspaces/law",
          logs: [{ category: "AuditEvent", enabled: true }],
        },
      },
    ]);
    c.reader.config.set(`${app.id}/config/web`.toLowerCase(), {
      properties: { minTlsVersion: "1.2", ftpsState: "FtpsOnly" },
    });
    c.reader.backupItems = [];
    await c.sync();
    const resolved = await c.findings();
    expect(
      resolved
        .filter((f) => f.status === "resolved")
        .map((f) => f.rule_id)
        .sort(),
    ).toEqual(["app.min_tls", "monitoring.no_diagnostics"]);
  });

  it("treats a diagnostic log whose enabled flag is not a boolean as unknown (CX-VREM4-03)", async () => {
    const c = await connection();
    const kv = vault("kv3");
    c.reader.graph = [kv];
    const diagnostics = (enabled: unknown) =>
      c.reader.config.set(
        `${kv.id}/providers/Microsoft.Insights/diagnosticSettings`.toLowerCase(),
        [
          {
            name: "to-law",
            properties: {
              workspaceId:
                "/subscriptions/x/resourceGroups/y/providers/Microsoft.OperationalInsights/workspaces/law",
              logs: [{ category: "AuditEvent", ...(enabled === undefined ? {} : { enabled }) }],
            },
          },
        ],
      );
    const diagnosticFindings = async () =>
      (await c.findings())
        .filter((f) => f.rule_id === "monitoring.no_diagnostics")
        .map((f) => f.status);

    // Unreadable flag on the first sync: no finding is created.
    diagnostics(null);
    await c.sync();
    expect(await diagnosticFindings()).toEqual([]);

    // Explicitly disabled: the finding opens.
    diagnostics(false);
    await c.sync();
    expect(await diagnosticFindings()).toEqual(["open"]);

    // Omitted or malformed again: the open finding is neither resolved nor duplicated.
    for (const value of [undefined, "true"]) {
      diagnostics(value);
      await c.sync();
      expect(await diagnosticFindings()).toEqual(["open"]);
    }
  });

  it("treats an enabled log entry with neither category nor group as unknown, and a setting without a destination or logs likewise (CX-VREM-R2-02, CX-VREM-R-02)", async () => {
    const c = await connection();
    const kv = vault("kv4");
    c.reader.graph = [kv];
    const diagnostics = (properties: Record<string, unknown>) =>
      c.reader.config.set(
        `${kv.id}/providers/Microsoft.Insights/diagnosticSettings`.toLowerCase(),
        [{ name: "to-law", properties }],
      );
    const workspaceId =
      "/subscriptions/x/resourceGroups/y/providers/Microsoft.OperationalInsights/workspaces/law";
    const diagnosticFindings = async () =>
      (await c.findings())
        .filter((f) => f.rule_id === "monitoring.no_diagnostics")
        .map((f) => f.status);

    // First sync with an enabled entry of unknown category: no finding.
    diagnostics({ workspaceId, logs: [{ enabled: true }] });
    await c.sync();
    expect(await diagnosticFindings()).toEqual([]);

    // A complete non-compliant setting opens the finding.
    diagnostics({ workspaceId, logs: [{ category: "AuditEvent", enabled: false }] });
    await c.sync();
    expect(await diagnosticFindings()).toEqual(["open"]);

    // Unreadable entry, missing destination or missing logs: neither resolved nor duplicated.
    for (const properties of [
      { workspaceId, logs: [{ enabled: true }] },
      { logs: [{ category: "AuditEvent", enabled: true }] },
      { workspaceId },
    ]) {
      diagnostics(properties);
      await c.sync();
      expect(await diagnosticFindings()).toEqual(["open"]);
    }
  });
});
