import type { Permission } from "@/lib/permissions";
import type { NotificationCategory } from "./types";

/**
 * The permission a notification of a category is sent and read under. The database decides
 * (`private.notification_permission`); this copy only keeps settings that cannot have an effect
 * off the page. A test compares the two.
 */
export const NOTIFICATION_PERMISSION: Record<NotificationCategory, Permission> = {
  budget_threshold: "costs.view",
  cost_anomaly: "costs.view",
  security_finding: "security.view",
  resource_health: "monitoring.view",
  monitor_alert: "monitoring.view",
  infrastructure_change: "changes.view",
  recommendation: "recommendations.view",
  sync_failed: "connections.view",
  credential_expiring: "connections.view",
  app_credential_expiry: "identity.view",
  identity_alert: "identity.view",
};
