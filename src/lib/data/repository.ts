import type { CostSummaryQuery } from "@/lib/domain/cost-aggregate";
import type {
  ActivityLogEntry,
  AlertWorkflowStatus,
  ForecastPoint,
  MonitorAlert,
  ProviderRecord,
  ProviderRecordSource,
  ProviderRecordView,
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
  GraphConnection,
  HealthEvent,
  HealthState,
  HistoryEntry,
  Invitation,
  Member,
  MetricName,
  MetricPoint,
  NotificationCategory,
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
import type {
  CredentialAlert,
  DirectoryCounts,
  DirectoryName,
  DirectoryObject,
  DirectoryObjectType,
  DirectoryQuery,
} from "@/lib/domain/directory";
import type { ReadNumbers } from "@/lib/domain/directory-read-numbers";
import type { DirectoryChange, DirectoryChangeQuery } from "@/lib/domain/directory-changes";
import type {
  DirectoryCheck,
  DirectoryChecks,
  DirectoryFinding,
} from "@/lib/domain/directory-findings";
import type {
  ApplicationHit,
  AzureIdentity,
  RelationKind,
  RelationQuery,
  RelationRows,
} from "@/lib/domain/directory-relations";
import type { SubscriptionDecision } from "@/lib/domain/subscription-choice";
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
  /**
   * Whether the member's role holds for every client or only for assigned ones. Records of the
   * whole organization are reserved to the first; the database enforces it.
   */
  clientAccess: "all" | "restricted";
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
  /** Restrict to these lower-cased ARM ids (at most 100; links Microsoft records to inventory). */
  externalKeys?: readonly string[];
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

/** Longest search text `directory_search` accepts. */
const MAX_DIRECTORY_SEARCH = 200;

/**
 * Search text for a Microsoft Entra list. The database compares it as plain text, so every sign
 * of a name or user principal name counts: `#`, `'`, `+`, `&`, brackets. Only control characters
 * are left out. A longer text is cut after whole characters and then finds everything that
 * contains its beginning.
 */
export function directorySearchText(input: string | undefined): string {
  return [...(input ?? "").replace(/\p{Cc}/gu, " ").trim()]
    .slice(0, MAX_DIRECTORY_SEARCH)
    .join("")
    .trim();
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

/** Microsoft records of C2–C6 sources (`provider_records`). */
export interface ProviderRecordQuery {
  clientId?: string | null;
  sources: readonly ProviderRecordSource[];
  subscriptionId?: string | null;
  /** Records concerning this Azure resource (lower-cased ARM id), deleted resources included. */
  resourceKey?: string | null;
  /** Default "current". */
  view?: ProviderRecordView;
  /** Microsoft time window (ISO dates, inclusive). */
  from?: string | null;
  to?: string | null;
}

export interface AlertQuery {
  clientId?: string | null;
  resourceKey?: string | null;
  statuses?: readonly AlertWorkflowStatus[];
  /** Default "current". */
  view?: ProviderRecordView;
}

export interface AlertUpdate {
  status?: AlertWorkflowStatus;
  assignedTo?: string | null;
  note?: string | null;
}

export interface ActivityQuery {
  clientId?: string | null;
  resourceId?: string | null;
  subscriptionId?: string | null;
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

/** A page of a list; 25 rows when no size is given, 200 at most. */
export interface PageQuery {
  page?: number;
  pageSize?: number;
}

/** Order of a paged list, applied to the complete list. */
export interface SortBy<Field extends string> {
  field: Field;
  direction: "asc" | "desc";
}
export type SyncJobSortField = "createdAt" | "connection" | "kind" | "trigger" | "status";
export type ReportSortField = "generatedAt" | "reportType" | "client" | "period" | "format";

export interface ReportQuery extends PageQuery {
  /** The newest first without it. */
  sort?: SortBy<ReportSortField>;
}

export interface SyncJobQuery extends PageQuery {
  /** The newest first without it. */
  sort?: SortBy<SyncJobSortField>;
  clientId?: string | null;
  connectionId?: string | null;
  statuses?: readonly SyncJob["status"][];
  kinds?: readonly SyncJob["kind"][];
}

export interface NotificationQuery extends PageQuery {
  unreadOnly?: boolean;
  categories?: readonly NotificationCategory[];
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

/** `shown` are the subscriptions the person saw; one found meanwhile stays as it is. */
export interface SubscriptionChoiceInput {
  connectionId: string;
  /**
   * The choice as the member saw it, per subscription. What they were not shown stays as it is,
   * and a choice that somebody else changed since is not overwritten (`CHOICE_CHANGED`).
   */
  seen: Readonly<Record<string, SubscriptionDecision>>;
  seenNewSubscriptions: Connection["newSubscriptions"];
  monitored: readonly string[];
  newSubscriptions: Connection["newSubscriptions"];
}
/** `RepositoryError.code` when somebody else changed the choice since it was shown. */
export const CHOICE_CHANGED = "CL003";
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

export interface DirectoryFindingQuery {
  check: DirectoryCheck;
  clientId?: string | null;
  connectionId?: string | null;
  page?: number;
  pageSize?: number;
}

export interface EstateRepository {
  readonly mode: WorkspaceMode;

  // reference data
  listClients(opts?: { includeArchived?: boolean }): Promise<Client[]>;
  /** Azure connections only. */
  listConnections(clientId?: string | null): Promise<Connection[]>;
  listSubscriptions(clientId?: string | null): Promise<Subscription[]>;
  listEnvironments(): Promise<Environment[]>;
  listProjects(clientId?: string | null): Promise<Project[]>;

  // Microsoft Entra directory (optional Microsoft Graph connections; needs `identity.view`)
  listGraphConnections(clientId?: string | null): Promise<GraphConnection[]>;
  /**
   * Stored objects Microsoft still returned, per Graph connection. Says nothing without the
   * source's complete read: callers show a count only together with that read's date.
   */
  directoryCounts(clientId?: string | null): Promise<Map<string, DirectoryCounts>>;
  /** How many records the reads of one connection returned, for its details. */
  directoryReadNumbers(connectionId: string): Promise<ReadNumbers>;
  /** Applications with a credential near or past its end date, one entry each. */
  listCredentialAlerts(clientId?: string | null): Promise<CredentialAlert[]>;
  /** Null when the connection is not visible to the reader. */
  searchDirectory(query: DirectoryQuery): Promise<Page<DirectoryObject> | null>;
  /** Directory objects of one client by object id, from every Graph connection it has. */
  directoryNames(clientId: string, objectIds: readonly string[]): Promise<DirectoryName[]>;
  /** One object, for a link to it; null when it is not stored or not visible to the reader. */
  getDirectoryObject(
    connectionId: string,
    type: DirectoryObjectType,
    objectId: string,
  ): Promise<DirectoryObject | null>;
  /** Applications of every directory the reader can see, by name or exact id (F-09). */
  searchApplications(search: string, limit?: number): Promise<ApplicationHit[]>;
  /** Owners, members, permissions or federated credentials; null when not visible. */
  directoryRelations<K extends RelationKind>(
    query: RelationQuery<K>,
  ): Promise<Page<RelationRows[K]> | null>;
  /** Service principals of managed identities by Azure resource id (F-08). */
  azureIdentities(clientId: string, resourceIds: readonly string[]): Promise<AzureIdentity[]>;
  /** Numbers of the identity checks per Graph connection. */
  directoryChecks(clientId?: string | null): Promise<Map<string, DirectoryChecks>>;
  /** Applications with an expired credential of any age, of every directory of the scope. */
  expiredApplications(query: {
    clientId?: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<DirectoryObject>>;
  /** The applications behind one check, of connected directories. */
  directoryFindings(query: DirectoryFindingQuery): Promise<Page<DirectoryFinding>>;
  /** Differences between complete reads, newest first (F-01). */
  listDirectoryChanges(query: DirectoryChangeQuery): Promise<Page<DirectoryChange>>;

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
  /** Azure Activity Log events as stored (C2 presentation; kept 90 days). */
  listActivityLog(query: ActivityQuery): Promise<Page<ActivityLogEntry>>;

  // C2–C6 Microsoft records
  listProviderRecords(query: ProviderRecordQuery): Promise<ProviderRecord[]>;
  /** Microsoft Cost Management forecast as last read (never actual cost). */
  listCostForecast(clientId: string | null): Promise<ForecastPoint[]>;
  listMonitorAlerts(query: AlertQuery): Promise<MonitorAlert[]>;
  getMonitorAlertHistory(alertId: string): Promise<HistoryEntry[]>;
  /** Changes the customer's workflow only (`monitoring.manage`). */
  updateMonitorAlert(alertId: string, update: AlertUpdate): Promise<void>;

  // synchronization
  /** Newest first. */
  listSyncJobs(query: SyncJobQuery): Promise<Page<SyncJob>>;
  /** Per-connection synchronization state, exact for every connection in scope. */
  getSyncStates(clientId?: string | null): Promise<SyncStateOverview>;
  /** `validate` reads only the list of subscriptions of an Azure connection. */
  requestSync(connectionId: string, kind?: "full" | "validate"): Promise<string>;
  /** Which subscriptions of an Azure connection are read (`connections.manage`). */
  chooseSubscriptions(input: SubscriptionChoiceInput): Promise<void>;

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
  /** The user's own notifications, newest first. */
  listNotifications(query?: NotificationQuery): Promise<Page<AppNotification>>;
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
  /** Newest first. */
  listReports(query?: ReportQuery): Promise<Page<ReportLogEntry>>;
  recordReport(entry: {
    clientId: string | null;
    /**
     * Subscription / project / environment refinement (F-404), or one directory of an identity
     * report (H-09); validated by the database.
     */
    scope?: FacetRefinement & { connectionId?: string | null };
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
