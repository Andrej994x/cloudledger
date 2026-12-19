import type { CostSummaryQuery } from "@/lib/domain/cost-aggregate";
import type {
  AppNotification,
  AuditEntry,
  Budget,
  BudgetAlert,
  Change,
  ChangeType,
  ClassificationRule,
  Client,
  Connection,
  CostRow,
  Environment,
  Finding,
  RecordView,
  SecureScore,
  FindingSource,
  FindingStatus,
  GovernancePolicy,
  HealthEvent,
  HealthState,
  HistoryEntry,
  Invitation,
  Member,
  MetricName,
  MetricPoint,
  NotificationPreference,
  Organization,
  Page,
  Priority,
  Project,
  Recommendation,
  RecommendationCategory,
  RecommendationStatus,
  Relationship,
  ReportLogEntry,
  SavedView,
  SavedViewPage,
  ReportType,
  Resource,
  ResourceCategory,
  Severity,
  Subscription,
  SyncJob,
  SyncStateOverview,
} from "@/lib/domain/types";
import type { Permission, Role } from "@/lib/permissions";

/**
 * The single data-access contract used by every feature page.
 *
 * Two implementations exist:
 *   - DemoRepository — deterministic synthetic data in the browser (public /demo)
 *   - LiveRepository — the user's Supabase session; Row Level Security scopes every query
 *
 * Because feature components only talk to this interface, the public demo runs the exact
 * same UI code as the authenticated product, without any route to real data.
 */

export type WorkspaceMode = "demo" | "live";

export interface WorkspaceUser {
  id: string;
  email: string;
  fullName: string | null;
  /** Profile picture in the private `avatars` bucket (live mode only). */
  avatarPath?: string | null;
}

export interface Workspace {
  mode: WorkspaceMode;
  /** Prefix for in-app links: "/demo" or "/app". */
  basePath: "/demo" | "/app";
  organization: Organization;
  user: WorkspaceUser;
  role: Role;
  permissions: readonly Permission[];
  /** Other organizations the user belongs to (live mode only). */
  memberships: { organizationId: string; name: string; role: Role; isDemo: boolean }[];
}

export type ResourceSortField =
  "name" | "providerType" | "resourceGroup" | "region" | "healthState" | "lastSeenAt" | "category";

export const UNASSIGNED = "unassigned" as const;

export interface FacetRefinement {
  subscriptionId?: string | null;
  projectId?: string | null;
  environmentId?: string | null;
}

export interface ResourceQuery {
  /** Restrict to these ids (at most 500; used to resolve names of referenced resources). */
  ids?: readonly string[];
  clientId?: string | null;
  subscriptionId?: string | null;
  search?: string;
  categories?: readonly ResourceCategory[];
  providerTypes?: readonly string[];
  regions?: readonly string[];
  resourceGroups?: readonly string[];
  environmentIds?: readonly string[];
  projectIds?: readonly string[];
  healthStates?: readonly HealthState[];
  /** Only resources Azure Resource Health returned a status for (F-07 coverage counts). */
  healthReported?: boolean;
  tag?: { key: string; value?: string } | null;
  includeDeleted?: boolean;
  sort?: { field: ResourceSortField; direction: "asc" | "desc" };
  page?: number;
  pageSize?: number;
  /** Return the heavy `properties` document (resource detail only). */
  withProperties?: boolean;
}

/**
 * Normalizes free-text search input. PostgREST filter values are part of a mini-language,
 * so only safe characters are kept; DemoRepository applies the same rule for parity.
 */
export function sanitizeSearch(input: string | undefined): string {
  return (input ?? "")
    .replace(/[^\p{L}\p{N} ._\-/:@]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

export interface Facet {
  facet: "category" | "region" | "provider_type" | "health_state" | "resource_group";
  value: string;
  count: number;
}

export interface FindingQuery {
  clientId?: string | null;
  resourceId?: string | null;
  statuses?: readonly FindingStatus[];
  severities?: readonly Severity[];
  sources?: readonly FindingSource[];
  /** Which records to list (default "current": Microsoft currently reports them). */
  view?: RecordView;
}

export interface RecommendationQuery {
  clientId?: string | null;
  resourceId?: string | null;
  statuses?: readonly RecommendationStatus[];
  categories?: readonly RecommendationCategory[];
  /** Advisor impact. */
  impacts?: readonly Priority[];
  /** Which records, from Advisor's state (default: current). */
  view?: RecordView;
  /** Records of the same Advisor recommendation (current and archived), by its identity. */
  providerIdentity?: string;
}

export interface ChangeQuery {
  clientId?: string | null;
  resourceId?: string | null;
  /** Only changes of resources in this subscription / project / environment (G-01). */
  scope?: FacetRefinement;
  changeTypes?: readonly ChangeType[];
  from?: string | null;
  to?: string | null;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface MetricQuery {
  resourceId: string;
  metrics: readonly MetricName[];
  granularity: "PT1H" | "P1D";
  from: string;
  to: string;
}

export interface HealthEventQuery {
  clientId?: string | null;
  resourceId?: string | null;
  activeOnly?: boolean;
  limit?: number;
}

export interface SyncJobQuery {
  clientId?: string | null;
  connectionId?: string | null;
  /** Newest jobs by creation time. */
  limit?: number;
}

export interface AuditQuery {
  clientId?: string | null;
  action?: string | null;
  page?: number;
  pageSize?: number;
}

export interface FindingUpdate {
  status?: FindingStatus;
  assignedTo?: string | null;
  note?: string | null;
}

export interface RecommendationUpdate {
  status?: RecommendationStatus;
  assignedTo?: string | null;
  note?: string | null;
}

export type BudgetInput = Omit<Budget, "id" | "createdAt"> & { id?: string };

export type ClassificationRuleInput = Omit<ClassificationRule, "id" | "createdAt"> & {
  id?: string;
};

export type PolicyInput = Omit<GovernancePolicy, "id"> & { id?: string };

export type ClientInput = Pick<
  Client,
  | "name"
  | "description"
  | "industry"
  | "color"
  | "contactName"
  | "contactEmail"
  | "contactPhone"
  | "website"
  | "tags"
  | "notes"
> & { id?: string };

export type ProjectInput = Pick<
  Project,
  "clientId" | "name" | "description" | "ownerName" | "color"
> & {
  id?: string;
};

/** Raised for actions that are intentionally unavailable in the public demo. */
export class DemoActionUnavailableError extends Error {
  constructor(action: string) {
    super(
      `${action} is not available in the public demo. Create a free account to try it with your own workspace.`,
    );
    this.name = "DemoActionUnavailableError";
  }
}

export interface EstateRepository {
  readonly mode: WorkspaceMode;

  // reference data
  listClients(opts?: { includeArchived?: boolean }): Promise<Client[]>;
  listConnections(clientId?: string | null): Promise<Connection[]>;
  listSubscriptions(clientId?: string | null): Promise<Subscription[]>;
  listEnvironments(): Promise<Environment[]>;
  listProjects(clientId?: string | null): Promise<Project[]>;

  // inventory & topology
  listResources(query: ResourceQuery): Promise<Page<Resource>>;
  getResource(id: string): Promise<Resource | null>;
  /** Facet counts of live resources in a client and optional subscription / project / environment. */
  resourceFacets(clientId?: string | null, refine?: FacetRefinement): Promise<Facet[]>;
  /** All live resources (without properties) and relationships of a scope, for maps. */
  getTopology(scope: { clientId: string; subscriptionId?: string | null }): Promise<{
    resources: Resource[];
    relationships: Relationship[];
  }>;
  listRelationshipsFor(
    resourceId: string,
  ): Promise<{ relationships: Relationship[]; related: Resource[] }>;

  // costs & budgets
  costSummary(query: CostSummaryQuery): Promise<CostRow[]>;
  resourceDailyCosts(resourceId: string, from: string, to: string): Promise<CostRow[]>;
  listBudgets(clientId?: string | null): Promise<Budget[]>;
  listBudgetAlerts(budgetId?: string | null): Promise<BudgetAlert[]>;
  saveBudget(input: BudgetInput): Promise<Budget>;
  deleteBudget(id: string): Promise<void>;

  // security
  listFindings(query: FindingQuery): Promise<Finding[]>;
  /** Microsoft Secure Score items as last read, per subscription (P-19). */
  listSecureScores(clientId: string | null): Promise<SecureScore[]>;
  getFindingHistory(findingId: string): Promise<HistoryEntry[]>;
  updateFinding(findingId: string, update: FindingUpdate): Promise<void>;

  // recommendations
  listRecommendations(query: RecommendationQuery): Promise<Recommendation[]>;
  getRecommendationHistory(recommendationId: string): Promise<HistoryEntry[]>;
  updateRecommendation(recommendationId: string, update: RecommendationUpdate): Promise<void>;

  // monitoring
  getMetrics(query: MetricQuery): Promise<MetricPoint[]>;
  latestMetricTimes(clientId?: string | null): Promise<Map<string, string>>;
  listHealthEvents(query: HealthEventQuery): Promise<HealthEvent[]>;

  // changes
  listChanges(query: ChangeQuery): Promise<Page<Change>>;

  // synchronization
  listSyncJobs(query: SyncJobQuery): Promise<SyncJob[]>;
  /** Per-connection synchronization state, exact for every connection in scope. */
  getSyncStates(clientId?: string | null): Promise<SyncStateOverview>;
  requestSync(connectionId: string): Promise<string>;
  /** Includes or excludes a subscription from synchronization (`connections.manage`). */
  setSubscriptionSelected(subscriptionId: string, selected: boolean): Promise<void>;

  // governance & classification
  listPolicies(): Promise<GovernancePolicy[]>;
  savePolicy(input: PolicyInput): Promise<void>;
  listClassificationRules(): Promise<ClassificationRule[]>;
  saveClassificationRule(input: ClassificationRuleInput): Promise<void>;
  deleteClassificationRule(id: string): Promise<void>;
  applyClassification(
    assignments: { id: string; project_id: string | null; environment_id: string | null }[],
  ): Promise<number>;
  setResourceClassification(
    resourceId: string,
    patch: { projectId?: string | null; environmentId?: string | null },
  ): Promise<void>;

  // clients & projects
  saveClient(input: ClientInput): Promise<Client>;
  archiveClient(id: string, archived: boolean): Promise<void>;
  saveProject(input: ProjectInput): Promise<Project>;

  // notifications
  listNotifications(opts?: { unreadOnly?: boolean; limit?: number }): Promise<AppNotification[]>;
  markNotificationsRead(ids: readonly string[] | "all"): Promise<void>;
  getNotificationPreferences(): Promise<NotificationPreference[]>;
  saveNotificationPreferences(prefs: readonly NotificationPreference[]): Promise<void>;

  // saved views (F-17): the signed-in user's own views in this organization
  listSavedViews(page: SavedViewPage): Promise<SavedView[]>;
  createSavedView(input: { page: SavedViewPage; name: string; state: unknown }): Promise<SavedView>;
  /** Fails when the view does not exist or is not the user's. */
  updateSavedView(id: string, patch: { name?: string; state?: unknown }): Promise<void>;
  /** Fails when the view does not exist or is not the user's. */
  deleteSavedView(id: string): Promise<void>;

  // audit & reports
  listAuditLogs(query: AuditQuery): Promise<Page<AuditEntry>>;
  listReports(): Promise<ReportLogEntry[]>;
  recordReport(entry: {
    clientId: string | null;
    /** Subscription / project / environment refinement (F-404); validated by the database. */
    scope?: FacetRefinement;
    reportType: ReportType;
    dateFrom: string;
    dateTo: string;
    format: "html" | "csv" | "pdf";
  }): Promise<void>;

  // organization administration
  listMembers(): Promise<Member[]>;
  listInvitations(): Promise<Invitation[]>;
  updateOrganization(patch: OrganizationPatch): Promise<void>;
  /** Role and client access. The database keeps at least one owner per organization. */
  updateMember(userId: string, patch: MemberPatch): Promise<void>;
  removeMember(userId: string): Promise<void>;
  /** Server-side token generation and email; returns a link the inviter can share. */
  createInvitation(input: InvitationInput): Promise<{ inviteUrl: string; emailSent: boolean }>;
  revokeInvitation(id: string): Promise<void>;
  updateProfile(patch: { fullName: string | null }): Promise<void>;
}

export type OrganizationPatch = Partial<
  Pick<Organization, "name" | "type" | "defaultCurrency" | "timezone" | "settings">
>;

export interface InvitationInput {
  email: string;
  role: Role;
  clientAccess: "all" | "restricted";
  clientIds: readonly string[];
}

export interface MemberPatch {
  role?: Role;
  clientAccess?: "all" | "restricted";
  /** Replaces the member's client list (only meaningful with restricted access). */
  clientIds?: readonly string[];
}
