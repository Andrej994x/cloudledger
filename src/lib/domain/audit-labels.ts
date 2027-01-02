/**
 * Readable names of audit actions (C7.3). The stored action (`sync.requested`) stays the filter
 * value, is exported beside the name, and is shown under "View details". An action without a
 * name here is shown as stored, never guessed.
 */

/** Entities audited by `private.audit_row_change` (created, updated, deleted). */
const ENTITY_LABEL = {
  organization: "Organization",
  client: "Client",
  member: "Member",
  invitation: "Invitation",
  connection: "Cloud connection",
  budget: "Budget",
  governance_policy: "Governance policy",
  project: "Project",
  classification_rule: "Classification rule",
} as const;

const VERBS = ["created", "updated", "deleted"] as const;

/** Explicit application events. */
const EVENT_LABEL: Record<string, string> = {
  "connection.validated": "Cloud connection validated",
  "connection.credentials_replaced": "Connection credentials replaced",
  "connection.credentials_revoked": "Connection credentials revoked",
  "connection.application_shared": "One application connected to Azure and Microsoft Graph",
  "connection.subscriptions_selected": "Monitored subscriptions changed",
  "connection.subscriptions_chosen": "Choice of subscriptions saved",
  "sync.requested": "Synchronization requested",
  "classification.applied": "Classification rules applied",
  "finding.status_changed": "Finding workflow status changed",
  "recommendation.status_changed": "Recommendation workflow status changed",
  "monitor_alert.status_changed": "Alert workflow status changed",
  "report.generated": "Report requested",
  "report.exported": "Report export requested",
  "settings.updated": "Settings updated",
  "demo.seeded": "Demo data added",
  "demo.reset": "Demo data reset",
};

export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Object.entries(ENTITY_LABEL).flatMap(([e, label]) =>
      VERBS.map((v) => [`${e}.${v}`, `${label} ${v}`]),
    ),
  ),
  ...EVENT_LABEL,
};

/** Every known action, by readable name. */
export const AUDIT_ACTIONS: readonly string[] = Object.keys(AUDIT_ACTION_LABELS).sort((a, b) =>
  auditActionLabel(a).localeCompare(auditActionLabel(b)),
);

export function auditActionLabel(action: string): string {
  return Object.hasOwn(AUDIT_ACTION_LABELS, action) ? AUDIT_ACTION_LABELS[action]! : action;
}
