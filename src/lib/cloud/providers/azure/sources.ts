import { createHash } from "node:crypto";
import type {
  ForecastRow,
  MonitorAlertSignal,
  ProviderRecordSignal,
  ProviderRecordSource,
} from "@/lib/cloud/contract";
import { IncompleteResultError } from "./transport";

/**
 * C2–C6 Microsoft sources (docs/analysis/azure-api-coverage/10_PROVIDER_CONTRACT_DRAFTS.md).
 * Queries and pure normalizers: every value is taken as Microsoft returned it; a missing
 * value stays null and nothing is computed, scored or concluded. Provider text is untrusted:
 * it is stored as text (bounded) and rendered as text, never as markup.
 */

export const SOURCE_API_VERSIONS = {
  locks: "2016-09-01",
  authorization: "2022-04-01",
  pricings: "2024-01-01",
} as const;

/** Resource Graph queries of the new sources (read-only POST query endpoint). */
export const SOURCE_QUERIES = {
  /**
   * Resource Graph change history (14 days, Microsoft). Resource and resource-container changes;
   * `changes` holds Microsoft's property-level differences.
   */
  changes: `resourcechanges
| union resourcecontainerchanges
| extend changeTime = todatetime(properties.changeAttributes.timestamp)
| where changeTime > ago(14d)
| project id, subscriptionId, changeTime,
    targetResourceId = tostring(properties.targetResourceId),
    targetResourceType = tostring(properties.targetResourceType),
    changeType = tostring(properties.changeType),
    changedBy = tostring(properties.changeAttributes.changedBy),
    changedByType = tostring(properties.changeAttributes.changedByType),
    clientType = tostring(properties.changeAttributes.clientType),
    operation = tostring(properties.changeAttributes.operation),
    correlationId = tostring(properties.changeAttributes.correlationId),
    changes = properties.changes`,
  policyAssignments: `policyresources
| where type =~ 'microsoft.authorization/policyassignments'
| project id, name, subscriptionId,
    displayName = tostring(properties.displayName),
    scope = tostring(properties.scope),
    policyDefinitionId = tostring(properties.policyDefinitionId),
    enforcementMode = tostring(properties.enforcementMode),
    description = tostring(properties.description)`,
  /** Microsoft's policy state records counted by assignment and compliance state. */
  policySummary: `policyresources
| where type =~ 'microsoft.policyinsights/policystates'
| extend assignmentId = tolower(tostring(properties.policyAssignmentId)),
    complianceState = tostring(properties.complianceState)
| summarize records = count(),
    assignmentName = any(tostring(properties.policyAssignmentName)),
    assignmentScope = any(tostring(properties.policyAssignmentScope))
    by subscriptionId, assignmentId, complianceState`,
  /** Only NonCompliant, Error and Conflicting state records are stored (OD-AZ-06). */
  policyStates: `policyresources
| where type =~ 'microsoft.policyinsights/policystates'
| extend complianceState = tostring(properties.complianceState)
| where complianceState in~ ('NonCompliant', 'Error', 'Conflicting')
| project id, subscriptionId, complianceState,
    resourceId = tostring(properties.resourceId),
    resourceType = tostring(properties.resourceType),
    assignmentId = tostring(properties.policyAssignmentId),
    assignmentName = tostring(properties.policyAssignmentName),
    definitionId = tostring(properties.policyDefinitionId),
    definitionName = tostring(properties.policyDefinitionName),
    definitionAction = tostring(properties.policyDefinitionAction),
    setDefinitionId = tostring(properties.policySetDefinitionId),
    definitionReferenceId = tostring(properties.policyDefinitionReferenceId),
    timestamp = tostring(properties.timestamp)`,
  alerts: `alertsmanagementresources
| where type =~ 'microsoft.alertsmanagement/alerts'
| project id, subscriptionId, essentials = properties.essentials`,
  backupItems: `recoveryservicesresources
| where type in~ ('microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems', 'microsoft.dataprotection/backupvaults/backupinstances')
| project id, type, subscriptionId, properties`,
  backupJobs: `recoveryservicesresources
| where type in~ ('microsoft.recoveryservices/vaults/backupjobs', 'microsoft.dataprotection/backupvaults/backupjobs')
| project id, type, subscriptionId, properties`,
  patchAssessment: `patchassessmentresources
| where type in~ ('microsoft.compute/virtualmachines/patchassessmentresults', 'microsoft.hybridcompute/machines/patchassessmentresults')
| project id, type, subscriptionId, properties`,
  impactedResources: `servicehealthresources
| where type =~ 'microsoft.resourcehealth/events/impactedresources'
| project id, subscriptionId, properties`,
  maintenance: `maintenanceresources
| where type =~ 'microsoft.maintenance/updates'
| project id, subscriptionId, properties`,
} as const;

// ------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------

type Row = Record<string, unknown>;

const obj = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
/** Text as returned, bounded; empty → null. */
export const text = (v: unknown, max = 500): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
/** ISO time, or null for absent, unparseable and the .NET minimum ("0001-01-01"). */
export const iso = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  if (Number.isNaN(t) || v.startsWith("0001-")) return null;
  return new Date(t).toISOString();
};
const sub = (row: Row): string | null =>
  typeof row.subscriptionId === "string" && row.subscriptionId
    ? row.subscriptionId.toLowerCase()
    : (/^\/subscriptions\/([0-9a-f-]{36})/i.exec(String(row.id ?? ""))?.[1]?.toLowerCase() ?? null);

/** A comparison key that fits the database (≤ 1000 characters); a hash for longer keys. */
export function recordKey(parts: readonly (string | null | undefined)[]): string {
  const key = parts.map((p) => (p ?? "").toLowerCase()).join("|");
  return key.length <= 900 ? key : `sha256:${createHash("sha256").update(key).digest("hex")}`;
}

/** Parent ARM id of a child id (`…/providers/X/name` → the part before `/providers/X`). */
export function parentResourceId(id: string, childMarker: RegExp): string | null {
  const m = childMarker.exec(id);
  return m ? id.slice(0, m.index) : null;
}

function record(
  source: ProviderRecordSource,
  row: Row,
  fields: Omit<ProviderRecordSignal, "source" | "subscriptionId" | "externalId" | "externalKey"> & {
    externalId?: string;
    externalKey?: string;
    subscriptionId?: string | null;
  },
): ProviderRecordSignal | null {
  const externalId = fields.externalId ?? (typeof row.id === "string" ? row.id : null);
  const subscriptionId = fields.subscriptionId ?? sub(row);
  if (!externalId || !subscriptionId) return null;
  return {
    source,
    subscriptionId,
    externalId: externalId.slice(0, 1000),
    externalKey: fields.externalKey ?? recordKey([externalId]),
    resourceId: fields.resourceId ? fields.resourceId.slice(0, 1000) : null,
    title: fields.title,
    state: fields.state,
    providerTime: fields.providerTime,
    data: fields.data,
  };
}

// ------------------------------------------------------------------------------------------
// C2: change history, locks, RBAC
// ------------------------------------------------------------------------------------------

/** At most this many property changes of one change record are kept. */
export const MAX_PROPERTY_CHANGES = 50;

export function parseChangeRow(row: Row): ProviderRecordSignal | null {
  const changes = obj(row.changes);
  const propertyChanges = Object.entries(changes)
    .slice(0, MAX_PROPERTY_CHANGES)
    .map(([path, v]) => {
      const c = obj(v);
      const value = (x: unknown) =>
        x === undefined || x === null
          ? null
          : (typeof x === "string" ? x : JSON.stringify(x)).slice(0, 500);
      return {
        path: path.slice(0, 300),
        propertyChangeType: text(c.propertyChangeType, 50),
        changeCategory: text(c.changeCategory, 50),
        previousValue: value(c.previousValue),
        newValue: value(c.newValue),
      };
    });
  const target = text(row.targetResourceId, 1000);
  return record("resource_change", row, {
    resourceId: target,
    title: text(row.targetResourceType, 300),
    state: text(row.changeType, 50),
    providerTime: iso(row.changeTime),
    data: {
      targetResourceType: text(row.targetResourceType, 300),
      changedBy: text(row.changedBy, 320),
      changedByType: text(row.changedByType, 50),
      clientType: text(row.clientType, 200),
      operation: text(row.operation, 300),
      correlationId: text(row.correlationId, 100),
      propertyChanges,
      propertyChangesTotal: Object.keys(changes).length,
    },
  });
}

/** Where a lock is defined: its id without `/providers/Microsoft.Authorization/locks/{name}`. */
export function lockScope(id: string): string | null {
  return parentResourceId(id, /\/providers\/microsoft\.authorization\/locks\/[^/]+$/i);
}

export function scopeLevel(
  scope: string | null,
): "subscription" | "resource_group" | "resource" | "management_group" | "root" | "unknown" {
  if (!scope) return "unknown";
  if (scope === "/") return "root";
  if (/^\/providers\/microsoft\.management\/managementgroups\//i.test(scope))
    return "management_group";
  if (/^\/subscriptions\/[^/]+$/i.test(scope)) return "subscription";
  if (/^\/subscriptions\/[^/]+\/resourcegroups\/[^/]+$/i.test(scope)) return "resource_group";
  if (/^\/subscriptions\/[^/]+\/resourcegroups\/[^/]+\/providers\//i.test(scope)) return "resource";
  return "unknown";
}

export function parseLockRow(row: Row, subscriptionId: string): ProviderRecordSignal | null {
  if (typeof row.id !== "string") return null;
  const p = obj(row.properties);
  const scope = lockScope(row.id);
  return record("lock", row, {
    subscriptionId: subscriptionId.toLowerCase(),
    resourceId: scope,
    title: text(row.name, 300),
    state: text(p.level, 50),
    providerTime: null,
    data: {
      scope,
      scopeLevel: scopeLevel(scope),
      notes: text(p.notes, 1000),
      owners: Array.isArray(p.owners)
        ? p.owners
            .slice(0, 20)
            .map((o) => text(obj(o).applicationId, 100))
            .filter(Boolean)
        : [],
    },
  });
}

export function parseRoleAssignmentRow(
  row: Row,
  subscriptionId: string,
): ProviderRecordSignal | null {
  if (typeof row.id !== "string") return null;
  const p = obj(row.properties);
  const scope = text(p.scope, 1000);
  const roleDefinitionId = text(p.roleDefinitionId, 1000);
  return record("role_assignment", row, {
    subscriptionId: subscriptionId.toLowerCase(),
    resourceId:
      scope && ["resource", "resource_group", "subscription"].includes(scopeLevel(scope))
        ? scope
        : null,
    title: roleDefinitionId ? roleDefinitionId.split("/").at(-1)! : null,
    state: text(p.principalType, 50),
    providerTime: iso(p.updatedOn) ?? iso(p.createdOn),
    data: {
      principalId: text(p.principalId, 100),
      principalType: text(p.principalType, 50),
      roleDefinitionId,
      roleDefinitionName: roleDefinitionId
        ? roleDefinitionId.split("/").at(-1)!.toLowerCase()
        : null,
      scope,
      scopeLevel: scopeLevel(scope),
      condition: text(p.condition, 2000),
      conditionVersion: text(p.conditionVersion, 20),
      description: text(p.description, 1000),
      delegatedManagedIdentityResourceId: text(p.delegatedManagedIdentityResourceId, 1000),
      createdOn: iso(p.createdOn),
      updatedOn: iso(p.updatedOn),
    },
  });
}

export function parseRoleDefinitionRow(
  row: Row,
  subscriptionId: string,
): ProviderRecordSignal | null {
  if (typeof row.id !== "string") return null;
  const p = obj(row.properties);
  const permissions = Array.isArray(p.permissions) ? p.permissions.slice(0, 10).map(obj) : [];
  const count = (k: string) =>
    permissions.reduce((n, x) => n + (Array.isArray(x[k]) ? (x[k] as unknown[]).length : 0), 0);
  return record("role_definition", row, {
    subscriptionId: subscriptionId.toLowerCase(),
    resourceId: null,
    title: text(p.roleName, 300),
    state: text(p.type, 50),
    providerTime: iso(p.updatedOn),
    data: {
      name: text(row.name, 100)?.toLowerCase() ?? null,
      roleName: text(p.roleName, 300),
      roleType: text(p.type, 50),
      description: text(p.description, 2000),
      actions: count("actions"),
      notActions: count("notActions"),
      dataActions: count("dataActions"),
      notDataActions: count("notDataActions"),
    },
  });
}

// ------------------------------------------------------------------------------------------
// C4: Defender plan settings (subscription level)
// ------------------------------------------------------------------------------------------

export function parsePricingRow(row: Row, subscriptionId: string): ProviderRecordSignal | null {
  if (typeof row.id !== "string" || typeof row.name !== "string") return null;
  const p = obj(row.properties);
  const extensions = Array.isArray(p.extensions)
    ? p.extensions.slice(0, 30).map((e) => {
        const x = obj(e);
        const status = obj(x.operationStatus);
        return {
          name: text(x.name, 100),
          isEnabled: typeof x.isEnabled === "string" ? x.isEnabled : bool(x.isEnabled),
          operationStatus: text(status.code, 50),
        };
      })
    : [];
  return record("defender_plan", row, {
    subscriptionId: subscriptionId.toLowerCase(),
    resourceId: null,
    title: text(row.name, 100),
    state: text(p.pricingTier, 50),
    providerTime: iso(p.enablementTime),
    data: {
      plan: text(row.name, 100),
      pricingTier: text(p.pricingTier, 50),
      subPlan: text(p.subPlan, 100),
      freeTrialRemainingTime: text(p.freeTrialRemainingTime, 50),
      enablementTime: iso(p.enablementTime),
      deprecated: bool(p.deprecated),
      replacedBy: Array.isArray(p.replacedBy)
        ? p.replacedBy
            .slice(0, 10)
            .map((r) => text(r, 100))
            .filter(Boolean)
        : [],
      enforce: text(p.enforce, 20),
      inherited: text(p.inherited, 20),
      inheritedFrom: text(p.inheritedFrom, 1000),
      resourcesCoverageStatus: text(p.resourcesCoverageStatus, 50),
      extensions,
    },
  });
}

// ------------------------------------------------------------------------------------------
// C5: Azure Policy
// ------------------------------------------------------------------------------------------

export const POLICY_STORED_STATES = ["NonCompliant", "Error", "Conflicting"] as const;

/**
 * One policy assignment summary per (subscription, assignment): Microsoft's assignment fields
 * when the assignment is visible at this scope, plus the count of Microsoft policy state records
 * per compliance state. Counts are as returned; no percentage is computed (OD-AZ-06).
 */
export function policyAssignmentRecords(
  assignments: readonly Row[],
  summary: readonly Row[],
): ProviderRecordSignal[] {
  const byId = new Map<string, Row>();
  for (const a of assignments) if (typeof a.id === "string") byId.set(a.id.toLowerCase(), a);
  const groups = new Map<
    string,
    {
      subscriptionId: string;
      assignmentId: string;
      name: string | null;
      scope: string | null;
      counts: Record<string, number>;
    }
  >();
  for (const s of summary) {
    const assignmentId = text(s.assignmentId, 1000);
    const subscriptionId = sub(s);
    const state = text(s.complianceState, 50) ?? "Unknown";
    const n = num(s.records);
    if (!assignmentId || !subscriptionId || n === null) continue;
    const key = `${subscriptionId}|${assignmentId.toLowerCase()}`;
    const g = groups.get(key) ?? {
      subscriptionId,
      assignmentId,
      name: text(s.assignmentName, 300),
      scope: text(s.assignmentScope, 1000),
      counts: {},
    };
    g.counts[state] = (g.counts[state] ?? 0) + n;
    groups.set(key, g);
  }
  // Assignments with no state records yet are still listed (counts not reported).
  for (const a of assignments) {
    const subscriptionId = sub(a);
    if (typeof a.id !== "string" || !subscriptionId) continue;
    const key = `${subscriptionId}|${a.id.toLowerCase()}`;
    if (!groups.has(key))
      groups.set(key, {
        subscriptionId,
        assignmentId: a.id,
        name: text(a.name, 300),
        scope: text(a.scope, 1000),
        counts: {},
      });
  }
  const out: ProviderRecordSignal[] = [];
  for (const g of groups.values()) {
    const a = byId.get(g.assignmentId.toLowerCase());
    const scope = text(a?.scope, 1000) ?? g.scope;
    out.push({
      source: "policy_assignment",
      subscriptionId: g.subscriptionId,
      externalId: g.assignmentId.slice(0, 1000),
      externalKey: recordKey([g.subscriptionId, g.assignmentId]),
      resourceId: null,
      title: text(a?.displayName, 500) ?? text(a?.name, 300) ?? g.name,
      state: a ? text(a.enforcementMode, 50) : null,
      providerTime: null,
      data: {
        assignmentName: text(a?.name, 300) ?? g.name,
        displayName: text(a?.displayName, 500),
        description: text(a?.description, 2000),
        scope,
        scopeLevel: scopeLevel(scope),
        policyDefinitionId: text(a?.policyDefinitionId, 1000),
        enforcementMode: a ? text(a.enforcementMode, 50) : null,
        assignmentVisible: !!a,
        stateCounts: Object.keys(g.counts).length ? g.counts : null,
      },
    });
  }
  return out;
}

export function parsePolicyStateRow(row: Row): ProviderRecordSignal | null {
  const resourceId = text(row.resourceId, 1000);
  const assignmentId = text(row.assignmentId, 1000);
  const state = text(row.complianceState, 50);
  if (!resourceId || !assignmentId || !state) return null;
  const definition = text(row.definitionReferenceId, 300) ?? text(row.definitionId, 1000);
  return record("policy_state", row, {
    externalId: typeof row.id === "string" ? row.id : `${assignmentId}|${definition}|${resourceId}`,
    externalKey: recordKey([assignmentId, definition, resourceId]),
    resourceId,
    title: text(row.definitionName, 300),
    state,
    providerTime: iso(row.timestamp),
    data: {
      resourceType: text(row.resourceType, 300),
      assignmentId,
      assignmentName: text(row.assignmentName, 300),
      definitionId: text(row.definitionId, 1000),
      definitionName: text(row.definitionName, 300),
      definitionAction: text(row.definitionAction, 50),
      setDefinitionId: text(row.setDefinitionId, 1000),
      definitionReferenceId: text(row.definitionReferenceId, 300),
    },
  });
}

// ------------------------------------------------------------------------------------------
// C5: Azure Monitor alerts
// ------------------------------------------------------------------------------------------

export function parseAlertRow(row: Row): MonitorAlertSignal | null {
  const subscriptionId = sub(row);
  if (typeof row.id !== "string" || !subscriptionId) return null;
  const e = obj(row.essentials);
  return {
    subscriptionId,
    externalId: row.id.slice(0, 1000),
    name: text(row.name, 500) ?? text(e.alertRule, 1000)?.split("/").at(-1) ?? null,
    severity: text(e.severity, 20),
    signalType: text(e.signalType, 50),
    monitorCondition: text(e.monitorCondition, 50),
    alertState: text(e.alertState, 50),
    monitorService: text(e.monitorService, 100),
    targetResourceId: text(e.targetResource, 1000),
    targetResourceName: text(e.targetResourceName, 500),
    targetResourceType: text(e.targetResourceType, 300),
    targetResourceGroup: text(e.targetResourceGroup, 300),
    alertRule: text(e.alertRule, 1000),
    description: text(e.description, 4000),
    startedAt: iso(e.startDateTime),
    lastModifiedAt: iso(e.lastModifiedDateTime),
    conditionResolvedAt: iso(e.monitorConditionResolvedDateTime),
    lastModifiedBy: text(e.lastModifiedUserName, 320),
  };
}

// ------------------------------------------------------------------------------------------
// C5: Backup (Recovery Services vaults and Backup vaults)
// ------------------------------------------------------------------------------------------

export function parseBackupItemRow(row: Row): ProviderRecordSignal | null {
  const type = String(row.type ?? "").toLowerCase();
  const p = obj(row.properties);
  if (
    type === "microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems"
  ) {
    return record("backup_item", row, {
      resourceId: text(p.sourceResourceId, 1000),
      title: text(p.friendlyName, 300),
      state: text(p.protectionState, 50),
      providerTime: iso(p.lastBackupTime),
      data: {
        vaultType: "recovery_services",
        vaultId: parentResourceId(String(row.id), /\/backupfabrics\//i),
        friendlyName: text(p.friendlyName, 300),
        workloadType: text(p.workloadType, 100),
        backupManagementType: text(p.backupManagementType, 100),
        protectionStatus: text(p.protectionStatus, 50),
        protectionState: text(p.protectionState, 50),
        healthStatus: text(p.healthStatus, 50),
        lastBackupStatus: text(p.lastBackupStatus, 50),
        lastBackupTime: iso(p.lastBackupTime),
        policyName: text(p.policyName, 300),
      },
    });
  }
  if (type === "microsoft.dataprotection/backupvaults/backupinstances") {
    const ds = obj(p.dataSourceInfo);
    const status = obj(p.protectionStatus);
    return record("backup_item", row, {
      resourceId: text(ds.resourceID, 1000) ?? text(ds.resourceId, 1000),
      title: text(p.friendlyName, 300),
      state: text(p.currentProtectionState, 50),
      providerTime: null,
      data: {
        vaultType: "backup_vault",
        vaultId: parentResourceId(String(row.id), /\/backupinstances\//i),
        friendlyName: text(p.friendlyName, 300),
        workloadType: text(ds.datasourceType, 200),
        protectionStatus: text(status.status, 50),
        protectionState: text(p.currentProtectionState, 50),
        policyId: text(obj(p.policyInfo).policyId, 1000),
      },
    });
  }
  return null;
}

export function parseBackupJobRow(row: Row): ProviderRecordSignal | null {
  const type = String(row.type ?? "").toLowerCase();
  const p = obj(row.properties);
  if (type === "microsoft.recoveryservices/vaults/backupjobs") {
    return record("backup_job", row, {
      resourceId: null,
      title: text(p.entityFriendlyName, 300),
      state: text(p.status, 50),
      providerTime: iso(p.startTime),
      data: {
        vaultType: "recovery_services",
        vaultId: parentResourceId(String(row.id), /\/backupjobs\//i),
        operation: text(p.operation, 100),
        status: text(p.status, 50),
        startTime: iso(p.startTime),
        endTime: iso(p.endTime),
        entityFriendlyName: text(p.entityFriendlyName, 300),
        backupManagementType: text(p.backupManagementType, 100),
        jobType: text(p.jobType, 100),
      },
    });
  }
  if (type === "microsoft.dataprotection/backupvaults/backupjobs") {
    return record("backup_job", row, {
      resourceId: text(p.dataSourceId, 1000),
      title: text(p.dataSourceName, 300),
      state: text(p.status, 50),
      providerTime: iso(p.startTime),
      data: {
        vaultType: "backup_vault",
        vaultId: parentResourceId(String(row.id), /\/backupjobs\//i),
        operation: text(p.operationCategory, 100) ?? text(p.operation, 100),
        status: text(p.status, 50),
        startTime: iso(p.startTime),
        endTime: iso(p.endTime),
        entityFriendlyName: text(p.dataSourceName, 300),
        dataSourceType: text(p.dataSourceType, 200),
      },
    });
  }
  return null;
}

// ------------------------------------------------------------------------------------------
// C5: patch assessment, impacted resources, maintenance updates
// ------------------------------------------------------------------------------------------

export function parsePatchAssessmentRow(row: Row): ProviderRecordSignal | null {
  if (typeof row.id !== "string") return null;
  const p = obj(row.properties);
  const counts = obj(p.availablePatchCountByClassification);
  const classified: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts)) {
    const n = num(v);
    if (n !== null) classified[k.slice(0, 50)] = n;
  }
  return record("patch_assessment", row, {
    resourceId: parentResourceId(row.id, /\/patchassessmentresults\//i),
    title: text(p.osType, 50),
    state: text(p.status, 50),
    providerTime: iso(p.lastModifiedDateTime) ?? iso(p.startDateTime),
    data: {
      status: text(p.status, 50),
      osType: text(p.osType, 50),
      rebootPending: bool(p.rebootPending),
      startDateTime: iso(p.startDateTime),
      lastModifiedDateTime: iso(p.lastModifiedDateTime),
      startedBy: text(p.startedBy, 50),
      availablePatchCountByClassification: Object.keys(classified).length ? classified : null,
      errorCode: text(obj(p.errorDetails).code, 100),
    },
  });
}

export function parseImpactedResourceRow(row: Row): ProviderRecordSignal | null {
  if (typeof row.id !== "string") return null;
  const p = obj(row.properties);
  const eventId = parentResourceId(row.id, /\/impactedresources\//i);
  return record("impacted_resource", row, {
    resourceId: text(p.targetResourceId, 1000),
    title: text(p.resourceName, 300),
    state: text(p.status, 50),
    providerTime: null,
    data: {
      eventId,
      trackingId: eventId?.split("/").at(-1) ?? null,
      targetResourceType: text(p.targetResourceType, 300),
      targetRegion: text(p.targetRegion, 100),
      resourceName: text(p.resourceName, 300),
      resourceGroup: text(p.resourceGroup, 300),
      status: text(p.status, 50),
    },
  });
}

export function parseMaintenanceUpdateRow(row: Row): ProviderRecordSignal | null {
  if (typeof row.id !== "string") return null;
  const p = obj(row.properties);
  return record("maintenance_update", row, {
    resourceId: text(p.resourceId, 1000),
    title: text(p.maintenanceScope, 100),
    state: text(p.status, 50),
    providerTime: iso(p.notBefore),
    data: {
      status: text(p.status, 50),
      maintenanceScope: text(p.maintenanceScope, 100),
      impactType: text(p.impactType, 50),
      impactDurationInSec: num(p.impactDurationInSec),
      notBefore: iso(p.notBefore),
      lastUpdateTime: iso(p.lastUpdateTime),
    },
  });
}

// ------------------------------------------------------------------------------------------
// C3: Cost Management forecast
// ------------------------------------------------------------------------------------------

/**
 * Parses a forecast page. Cost, UsageDate and Currency are required for every row (missing →
 * `malformed`, never zero); CostStatus is kept as returned and null when the column is absent.
 */
export function parseForecastRows(
  columns: readonly { name: string }[],
  rows: readonly unknown[][],
): ForecastRow[] {
  const idx = (name: string) =>
    columns.findIndex(
      (c) => typeof c?.name === "string" && c.name.toLowerCase() === name.toLowerCase(),
    );
  const cCost = [idx("Cost"), idx("PreTaxCost"), idx("totalCost")].find((i) => i >= 0) ?? -1;
  const cDate = idx("UsageDate");
  const cCur = idx("Currency");
  const cStatus = idx("CostStatus");
  if (cCost < 0 || cDate < 0 || cCur < 0)
    throw new IncompleteResultError("malformed", "Cost Management forecast");
  const out: ForecastRow[] = [];
  for (const row of rows) {
    if (!Array.isArray(row))
      throw new IncompleteResultError("malformed", "Cost Management forecast");
    const raw = row[cCost];
    const cost =
      typeof raw === "number" && Number.isFinite(raw)
        ? raw
        : typeof raw === "string" && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(raw)
          ? Number(raw)
          : null;
    const currency = typeof row[cCur] === "string" ? row[cCur].trim().toUpperCase() : "";
    const d = String(row[cDate] ?? "");
    const usageDate = /^\d{8}$/.test(d)
      ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
      : /^\d{4}-\d{2}-\d{2}/.test(d)
        ? d.slice(0, 10)
        : "";
    if (cost === null || !Number.isFinite(cost) || !/^[A-Z]{3}$/.test(currency) || !usageDate)
      throw new IncompleteResultError("malformed", "Cost Management forecast");
    out.push({
      usageDate,
      cost,
      currency,
      costStatus: cStatus >= 0 ? text(row[cStatus], 50) : null,
    });
  }
  return out;
}

/** Parses each row with `fn`, counting the rows that could not be recognized. */
export function parseAll<T>(rows: readonly Row[], fn: (r: Row) => T | null) {
  const out: T[] = [];
  let skipped = 0;
  for (const r of rows) {
    const v = fn(r);
    if (v) out.push(v);
    else skipped++;
  }
  return { rows: out, skipped };
}
