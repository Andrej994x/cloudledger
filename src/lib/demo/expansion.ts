import type {
  ActivityLogEntry,
  Client,
  Connection,
  ForecastPoint,
  HistoryEntry,
  MonitorAlert,
  ProviderRecord,
  Resource,
  Subscription,
} from "@/lib/domain/types";
import { Rng, stableUuid } from "./prng";

/**
 * Synthetic C2–C6 records for the public demo (Microsoft change history, locks, role
 * assignments, Defender plans, Azure Policy, Azure Monitor alerts, Backup, patch assessment,
 * Service Health impacted resources, maintenance updates, Cost Management forecast and Activity
 * Log events). Deterministic from the base estate; every value is fictional and shaped like the
 * documented Microsoft responses. Nothing here is a recorded Azure response.
 */

export interface DemoExpansion {
  providerRecords: ProviderRecord[];
  forecast: ForecastPoint[];
  monitorAlerts: MonitorAlert[];
  alertHistory: Record<string, HistoryEntry[]>;
  activityLog: ActivityLogEntry[];
}

const DAY = 86_400_000;

export function generateExpansion(input: {
  now: Date;
  today: string;
  clients: Client[];
  connections: Connection[];
  subscriptions: Subscription[];
  resources: Resource[];
  currencyByClient: Map<string, string>;
  /** Average daily actual cost per subscription (to shape a plausible synthetic forecast). */
  dailyCostBySubscription: Map<string, number>;
}): DemoExpansion {
  const { now, subscriptions, resources } = input;
  const nowMs = now.getTime();
  const ago = (days: number, hours = 0) =>
    new Date(nowMs - days * DAY - hours * 3_600_000).toISOString();
  const records: ProviderRecord[] = [];
  const alerts: MonitorAlert[] = [];
  const alertHistory: Record<string, HistoryEntry[]> = {};
  const activity: ActivityLogEntry[] = [];
  const forecast: ForecastPoint[] = [];

  const rec = (
    sub: Subscription,
    source: ProviderRecord["source"],
    externalId: string,
    fields: Partial<ProviderRecord>,
  ): ProviderRecord => {
    const r: ProviderRecord = {
      id: stableUuid(`record:${sub.id}:${source}:${externalId}`),
      clientId: sub.clientId,
      subscriptionId: sub.id,
      source,
      externalId,
      resourceKey: null,
      title: null,
      state: null,
      providerTime: null,
      data: {},
      firstObservedAt: ago(30),
      observedAt: ago(0, 2),
      notReturnedSince: null,
      ...fields,
    };
    records.push(r);
    return r;
  };

  const resBySub = new Map<string, Resource[]>();
  for (const r of resources)
    if (!r.deletedAt)
      resBySub.set(r.subscriptionId, [...(resBySub.get(r.subscriptionId) ?? []), r]);
  const deleted = resources.filter((r) => r.deletedAt);

  for (const sub of subscriptions) {
    const rng = new Rng(`expansion:${sub.id}`);
    const root = `/subscriptions/${sub.externalId}`;
    const list = resBySub.get(sub.id) ?? [];
    const vms = list.filter(
      (r) => r.providerType.toLowerCase() === "microsoft.compute/virtualmachines",
    );
    const groups = [...new Set(list.map((r) => r.resourceGroup).filter((g): g is string => !!g))];

    // ---- C2: Resource Graph change history (14 days) -----------------------------------------
    for (const [i, r] of list.slice(0, 8).entries()) {
      const when = ago(rng.int(0, 13), rng.int(0, 23));
      rec(
        sub,
        "resource_change",
        `${r.externalId}/providers/Microsoft.Resources/changes/demo-${i}`,
        {
          resourceKey: r.externalId.toLowerCase(),
          title: r.providerType.toLowerCase(),
          state: i === 0 ? "Create" : "Update",
          providerTime: when,
          data: {
            targetResourceType: r.providerType.toLowerCase(),
            changedBy:
              i % 3 === 0 ? "automation-app (application id)" : `operator${i}@contoso-demo.example`,
            changedByType: i % 3 === 0 ? "AppId" : "User",
            clientType: i % 2 === 0 ? "Azure Portal" : "Terraform",
            operation: `${r.providerType}/write`,
            correlationId: `demo-corr-${sub.id.slice(0, 6)}-${i}`,
            propertyChanges:
              i === 0
                ? []
                : [
                    {
                      path: "tags.costCenter",
                      propertyChangeType: "Update",
                      changeCategory: "User",
                      previousValue: "CC-100",
                      newValue: "CC-200",
                    },
                  ],
            propertyChangesTotal: i === 0 ? 0 : 1,
          },
        },
      );
    }
    // A deleted resource that is no longer in the inventory.
    for (const r of deleted.filter((d) => d.subscriptionId === sub.id).slice(0, 1))
      rec(
        sub,
        "resource_change",
        `${r.externalId}/providers/Microsoft.Resources/changes/demo-delete`,
        {
          resourceKey: r.externalId.toLowerCase(),
          title: r.providerType.toLowerCase(),
          state: "Delete",
          providerTime: r.deletedAt,
          data: {
            targetResourceType: r.providerType.toLowerCase(),
            changedBy: "operator@contoso-demo.example",
            changedByType: "User",
            clientType: "Azure Portal",
            operation: `${r.providerType}/delete`,
            correlationId: null,
            propertyChanges: [],
            propertyChangesTotal: 0,
          },
        },
      );

    // ---- C2: management locks ------------------------------------------------------------
    if (groups[0])
      rec(
        sub,
        "lock",
        `${root}/resourceGroups/${groups[0]}/providers/Microsoft.Authorization/locks/do-not-delete`,
        {
          resourceKey: `${root}/resourcegroups/${groups[0]}`.toLowerCase(),
          title: "do-not-delete",
          state: "CanNotDelete",
          data: {
            scope: `${root}/resourceGroups/${groups[0]}`,
            scopeLevel: "resource_group",
            notes: "Production data",
            owners: [],
          },
        },
      );
    if (vms[0] && rng.chance(0.6))
      rec(sub, "lock", `${vms[0].externalId}/providers/Microsoft.Authorization/locks/read-only`, {
        resourceKey: vms[0].externalId.toLowerCase(),
        title: "read-only",
        state: "ReadOnly",
        data: { scope: vms[0].externalId, scopeLevel: "resource", notes: null, owners: [] },
      });

    // ---- C2: RBAC (principals by id and type only) ---------------------------------------
    const roles = [
      ["acdd72a7-3385-48ef-bd42-f606fba81ae7", "Reader", "BuiltInRole"],
      ["b24988ac-6180-42a0-ab88-20f7382dd24c", "Contributor", "BuiltInRole"],
      ["8e3af657-a8ff-443c-a75c-2fe8c4bcb635", "Owner", "BuiltInRole"],
    ] as const;
    const principalTypes = ["User", "Group", "ServicePrincipal", "ServicePrincipal"] as const;
    for (const [i, type] of principalTypes.entries()) {
      const role = roles[i % roles.length]!;
      const scope = i === 3 && groups[0] ? `${root}/resourceGroups/${groups[0]}` : root;
      rec(
        sub,
        "role_assignment",
        `${root}/providers/Microsoft.Authorization/roleAssignments/${stableUuid(`ra:${sub.id}:${i}`)}`,
        {
          resourceKey: scope.toLowerCase(),
          title: role[0],
          state: type,
          providerTime: ago(60 + i * 7),
          data: {
            principalId: stableUuid(`principal:${sub.clientId}:${i}`),
            principalType: type,
            roleDefinitionId: `${root}/providers/Microsoft.Authorization/roleDefinitions/${role[0]}`,
            roleDefinitionName: role[0],
            scope,
            scopeLevel: scope === root ? "subscription" : "resource_group",
            condition: null,
            description: null,
            createdOn: ago(60 + i * 7),
            updatedOn: ago(60 + i * 7),
          },
        },
      );
    }
    for (const role of roles)
      rec(
        sub,
        "role_definition",
        `${root}/providers/Microsoft.Authorization/roleDefinitions/${role[0]}`,
        {
          title: role[1],
          state: role[2],
          data: {
            name: role[0],
            roleName: role[1],
            roleType: role[2],
            description: `${role[1]} (built-in role)`,
            actions: 1,
            notActions: 0,
            dataActions: 0,
            notDataActions: 0,
          },
        },
      );

    // ---- C4: Defender plan settings -------------------------------------------------------
    const plans: [string, string, string | null, string | null][] = [
      ["VirtualMachines", "Standard", "P2", "FullyCovered"],
      ["StorageAccounts", "Standard", "DefenderForStorageV2", null],
      ["SqlServers", rng.chance(0.5) ? "Standard" : "Free", null, null],
      ["KeyVaults", "Free", null, null],
      ["Arm", "Free", null, null],
    ];
    for (const [plan, tier, subPlan, coverage] of plans)
      rec(sub, "defender_plan", `${root}/providers/Microsoft.Security/pricings/${plan}`, {
        title: plan,
        state: tier,
        providerTime: tier === "Standard" ? ago(120) : null,
        data: {
          plan,
          pricingTier: tier,
          subPlan,
          enablementTime: tier === "Standard" ? ago(120) : null,
          resourcesCoverageStatus: coverage,
          deprecated: null,
          replacedBy: [],
          extensions:
            plan === "VirtualMachines"
              ? [{ name: "AgentlessVmScanning", isEnabled: "True", operationStatus: null }]
              : [],
        },
      });

    // ---- C5: Azure Policy ----------------------------------------------------------------
    const assignment = `${root}/providers/Microsoft.Authorization/policyAssignments/require-tags`;
    const nonCompliant = list.filter((r) => !r.tags || !("costCenter" in r.tags)).slice(0, 4);
    rec(sub, "policy_assignment", assignment, {
      title: "Require a costCenter tag",
      state: "Default",
      data: {
        assignmentName: "require-tags",
        displayName: "Require a costCenter tag",
        scope: root,
        scopeLevel: "subscription",
        enforcementMode: "Default",
        assignmentVisible: true,
        stateCounts: {
          Compliant: Math.max(list.length - nonCompliant.length, 0),
          NonCompliant: nonCompliant.length,
        },
      },
    });
    rec(
      sub,
      "policy_assignment",
      `/providers/Microsoft.Management/managementGroups/demo-root/providers/Microsoft.Authorization/policyAssignments/allowed-locations`,
      {
        title: "allowed-locations",
        state: null,
        data: {
          assignmentName: "allowed-locations",
          displayName: null,
          scope: "/providers/Microsoft.Management/managementGroups/demo-root",
          scopeLevel: "management_group",
          enforcementMode: null,
          assignmentVisible: false,
          stateCounts: { Compliant: list.length },
        },
      },
    );
    for (const r of nonCompliant)
      rec(sub, "policy_state", `${assignment}|${r.externalId}`, {
        resourceKey: r.externalId.toLowerCase(),
        title: "Require a tag on resources",
        state: "NonCompliant",
        providerTime: ago(0, 6),
        data: {
          resourceType: r.providerType,
          assignmentId: assignment,
          assignmentName: "require-tags",
          definitionName: "Require a tag on resources",
          definitionAction: "audit",
        },
      });

    // ---- C5: Backup items and jobs (both vault types) ------------------------------------
    const vault = `${root}/resourceGroups/${groups[0] ?? "rg-backup"}/providers/Microsoft.RecoveryServices/vaults/rsv-demo`;
    for (const [i, vm] of vms.slice(0, 2).entries()) {
      rec(
        sub,
        "backup_item",
        `${vault}/backupFabrics/Azure/protectionContainers/iaasvmcontainerv2;${vm.name}/protectedItems/vm;${vm.name}`,
        {
          resourceKey: vm.externalId.toLowerCase(),
          title: vm.name,
          state: "Protected",
          providerTime: ago(0, 8 + i),
          data: {
            vaultType: "recovery_services",
            vaultId: vault,
            friendlyName: vm.name,
            workloadType: "VM",
            protectionStatus: "Healthy",
            protectionState: "Protected",
            healthStatus: "Passed",
            lastBackupStatus: i === 1 ? "Failed" : "Completed",
            lastBackupTime: ago(0, 8 + i),
            policyName: "DefaultPolicy",
          },
        },
      );
      for (let d = 0; d < 3; d++)
        rec(sub, "backup_job", `${vault}/backupJobs/${stableUuid(`job:${vm.id}:${d}`)}`, {
          title: vm.name,
          state: i === 1 && d === 0 ? "Failed" : "Completed",
          providerTime: ago(d, 9),
          data: {
            vaultType: "recovery_services",
            vaultId: vault,
            operation: "Backup",
            status: i === 1 && d === 0 ? "Failed" : "Completed",
            startTime: ago(d, 9),
            endTime: ago(d, 8),
            entityFriendlyName: vm.name,
            backupManagementType: "AzureIaasVM",
            jobType: "AzureIaaSVMJob",
          },
        });
    }

    // ---- C5: patch assessment ------------------------------------------------------------
    for (const [i, vm] of vms.slice(0, 3).entries())
      rec(sub, "patch_assessment", `${vm.externalId}/patchAssessmentResults/latest`, {
        resourceKey: vm.externalId.toLowerCase(),
        title: i % 2 ? "Windows" : "Linux",
        state: "Succeeded",
        providerTime: ago(1, i),
        data: {
          status: "Succeeded",
          osType: i % 2 ? "Windows" : "Linux",
          rebootPending: i === 2,
          startDateTime: ago(1, i + 1),
          lastModifiedDateTime: ago(1, i),
          availablePatchCountByClassification: { critical: i, security: i + 1, other: 2 },
        },
      });

    // ---- C5: maintenance updates ---------------------------------------------------------
    if (vms[0])
      rec(
        sub,
        "maintenance_update",
        `${root}/providers/Microsoft.Maintenance/updates/${stableUuid(`mu:${sub.id}`)}`,
        {
          resourceKey: vms[0].externalId.toLowerCase(),
          title: "Host",
          state: "Pending",
          providerTime: new Date(nowMs + 3 * DAY).toISOString(),
          data: {
            status: "Pending",
            maintenanceScope: "Host",
            impactType: "Freeze",
            impactDurationInSec: 30,
            notBefore: new Date(nowMs + 3 * DAY).toISOString(),
          },
        },
      );

    // ---- C5: Azure Monitor fired alerts --------------------------------------------------
    for (const [i, vm] of vms.slice(0, 2).entries()) {
      const id = `${root}/providers/Microsoft.AlertsManagement/alerts/${stableUuid(`alert:${vm.id}`)}`;
      const fired = i === 0;
      const reviewPending = !fired && !alerts.some((a) => a.monitorCondition === "Resolved");
      const alert: MonitorAlert = {
        id: stableUuid(`alert-row:${vm.id}`),
        clientId: sub.clientId,
        subscriptionId: sub.id,
        externalId: id,
        name: fired ? `High CPU on ${vm.name}` : `Heartbeat missing on ${vm.name}`,
        severity: fired ? "Sev1" : "Sev3",
        signalType: fired ? "Metric" : "Log",
        monitorCondition: fired ? "Fired" : "Resolved",
        alertState: fired ? "New" : "Closed",
        monitorService: fired ? "Platform" : "Log Analytics",
        targetResourceKey: vm.externalId.toLowerCase(),
        targetResourceName: vm.name,
        targetResourceType: vm.providerType.toLowerCase(),
        targetResourceGroup: vm.resourceGroup,
        alertRule: `${root}/resourceGroups/${vm.resourceGroup}/providers/Microsoft.Insights/metricAlerts/cpu-high`,
        description: fired ? "Average CPU above the rule's threshold (synthetic)." : null,
        startedAt: ago(fired ? 0 : 3, fired ? 3 : 0),
        lastModifiedAt: ago(0, 2),
        conditionResolvedAt: fired ? null : ago(2),
        lastModifiedBy: "System",
        firstObservedAt: ago(fired ? 0 : 3, fired ? 2 : 0),
        observedAt: ago(0, 2),
        notReturnedSince: null,
        // O-2: one alert is resolved in Azure while the team has not closed its own item.
        status: fired || reviewPending ? "open" : "resolved",
        assignedTo: null,
        statusChangedAt: fired || reviewPending ? null : ago(2),
      };
      alerts.push(alert);
      alertHistory[alert.id] = [
        {
          id: stableUuid(`alert-hist:${vm.id}:0`),
          eventType: "detected",
          fromStatus: null,
          toStatus: null,
          note: `Azure Monitor: monitor condition ${alert.monitorCondition}, alert state ${alert.alertState}.`,
          actorLabel: "Azure Monitor (via synchronization)",
          createdAt: alert.firstObservedAt,
        },
      ];
    }

    // ---- C2: Activity Log events ---------------------------------------------------------
    for (const [i, r] of list.slice(0, 6).entries())
      activity.push({
        id: stableUuid(`activity:${r.id}:${i}`),
        clientId: sub.clientId,
        subscriptionId: sub.id,
        resourceId: r.id,
        resourceExternalId: r.externalId,
        operationName: `${r.providerType}/write`,
        status: i === 4 ? "Failed" : "Succeeded",
        caller:
          i % 3 === 0 ? "automation-app (application id)" : `operator${i}@contoso-demo.example`,
        level: i === 4 ? "Error" : "Informational",
        category: "Administrative",
        correlationId: `demo-corr-${sub.id.slice(0, 6)}-${i}`,
        eventTime: ago(rng.int(0, 6), rng.int(0, 23)),
      });

    // ---- C3: forecast (today to end of month), in the client's currency ------------------
    const currency = input.currencyByClient.get(sub.clientId) ?? "EUR";
    const base = input.dailyCostBySubscription.get(sub.id) ?? 0;
    if (base > 0) {
      const d = new Date(`${input.today}T00:00:00Z`);
      const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
      for (let t = d.getTime(); t <= end.getTime(); t += DAY)
        forecast.push({
          clientId: sub.clientId,
          subscriptionId: sub.id,
          usageDate: new Date(t).toISOString().slice(0, 10),
          cost: Math.round(base * (1 + 0.04 * rng.normal()) * 100) / 100,
          currency,
          costStatus: "Forecast",
          retrievedAt: ago(0, 2),
        });
    }
  }

  // One lock that a later complete read no longer returned shows how absence is presented
  // (kept as last observed; never "removed").
  const locks = records.filter((r) => r.source === "lock");
  if (locks.length > 1) locks[locks.length - 1]!.notReturnedSince = ago(4);
  return {
    providerRecords: records,
    forecast,
    monitorAlerts: alerts,
    alertHistory,
    activityLog: activity,
  };
}
