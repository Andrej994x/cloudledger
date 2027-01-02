import type { SupabaseClient } from "@supabase/supabase-js";
import type { CostSummaryQuery } from "@/lib/domain/cost-aggregate";
import type {
  Budget,
  Client,
  CostRow,
  HistoryEntry,
  Member,
  NotificationPreference,
  Page,
  Project,
  Resource,
  SavedViewPage,
} from "@/lib/domain/types";
import { addDays } from "@/lib/domain/dates";
import type { DirectoryName, DirectoryObjectType, DirectoryQuery } from "@/lib/domain/directory";
import type { DirectoryChangeQuery } from "@/lib/domain/directory-changes";
import { latestNumbers } from "@/lib/domain/directory-read-numbers";
import type { AzureIdentity, RelationKind, RelationQuery } from "@/lib/domain/directory-relations";
import { MFA_REQUIRED_CODE, STEP_UP_CODE } from "@/lib/mfa/step-up";
import type { Role } from "@/lib/permissions";
import type { Database, Json } from "@/types/database";
import * as m from "./mappers";
import { readAll, readSteady } from "./read-all";
import { ADVISOR_CLOSED_STATUSES } from "@/lib/domain/provider-state";

export { sanitizeSearch };
import { lookupParts } from "./fetch-all";
import {
  UNASSIGNED,
  directorySearchText,
  sanitizeSearch,
  type ActivityQuery,
  type AlertQuery,
  type AlertUpdate,
  type ProviderRecordQuery,
  type AuditQuery,
  type BudgetInput,
  type ChangeQuery,
  type ClassificationRuleInput,
  type ClientInput,
  type DirectoryFindingQuery,
  type EstateRepository,
  type Facet,
  type FacetRefinement,
  type FindingQuery,
  type FindingUpdate,
  type HealthEventQuery,
  type InvitationInput,
  type MemberPatch,
  type MetricQuery,
  type NotificationQuery,
  type OrganizationPatch,
  type PageQuery,
  type PolicyInput,
  type SubscriptionChoiceInput,
  type ProjectInput,
  type RecommendationQuery,
  type RecommendationUpdate,
  type ResourceQuery,
  type ReportQuery,
  type ReportSortField,
  type ResourceSortField,
  type SyncJobQuery,
  type SyncJobSortField,
} from "./repository";

/**
 * Live data access through the user's own Supabase session.
 *
 * Every query is additionally filtered by organization for clarity and index usage, but the
 * security boundary is Row Level Security in the database: this code holds no privileges
 * the signed-in user does not have, and never sees provider credentials.
 */

type Db = SupabaseClient<Database>;

export class RepositoryError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    /** The message is the database's or the network's own text, not CloudLedger's (C71-B1). */
    readonly unexplained = false,
  ) {
    super(message);
    this.name = "RepositoryError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function check<T>(res: {
  data: T;
  error: { message: string; code?: string } | null;
}): NonNullable<T> {
  if (res.error) fail(res.error);
  return res.data as NonNullable<T>;
}

/**
 * One page of a list. PostgREST answers a page past the end (records removed while it was open)
 * with an error that names the real number of rows; that is an empty page of a known list, and
 * the caller then shows the last page that exists.
 */
function pageOf<Row, T>(
  res: {
    data: Row[] | null;
    count: number | null;
    error: { message: string; code?: string; details?: string } | null;
  },
  map: (row: Row) => T,
): Page<T> {
  const known =
    res.error?.code === "PGRST103" && /only (\d+) rows/.exec(res.error.details ?? "")?.[1];
  if (known) return { rows: [], total: Number(known) };
  const rows = check(res);
  return { rows: rows.map(map), total: res.count ?? rows.length };
}

/** One page as CloudLedger's own database functions answer it; null when nothing is visible. */
function pageRows(res: {
  data: Json;
  error: { message: string; code?: string } | null;
}): Page<Record<string, unknown>> | null {
  if (res.error) fail(res.error);
  return res.data as unknown as Page<Record<string, unknown>> | null;
}

/** `raise exception` in CloudLedger's own database functions, written for the reader. */
const RAISED_BY_CLOUDLEDGER = "P0001";

function fail(e: { message: string; code?: string }): never {
  const message = friendlyError(e);
  throw new RepositoryError(
    message,
    errorCode(e),
    message === e.message && e.code !== RAISED_BY_CLOUDLEDGER,
  );
}

/** MFA refusals keep their own code, so the app can ask for an authenticator code. */
function errorCode(e: { message: string; code?: string }): string | undefined {
  if (e.message === STEP_UP_CODE) return STEP_UP_CODE;
  if (e.message === MFA_REQUIRED_CODE) return MFA_REQUIRED_CODE;
  return e.code;
}

/**
 * Under RLS an UPDATE/DELETE the caller may not perform matches no rows instead of failing,
 * so administrative writes return the affected keys and treat "none" as an error.
 */
function checkAffected<T>(
  res: { data: T[] | null; error: { message: string; code?: string } | null },
  what: string,
): void {
  const rows = check(res);
  if (!Array.isArray(rows) || rows.length === 0)
    throw new RepositoryError(
      `${what} was not changed. It may no longer exist, or your role does not allow it.`,
    );
}

function friendlyError(e: { message: string; code?: string }): string {
  if (e.message === STEP_UP_CODE) return "Confirm with your authenticator app to continue.";
  if (e.message === MFA_REQUIRED_CODE) return "Verify with your authenticator app to continue.";
  if (e.code === "42501") return "You do not have permission to perform this action.";
  if (e.code === "23505") return "An item with the same name or key already exists.";
  if (e.code === "23503") return "A referenced item no longer exists or belongs to another client.";
  if (e.code === "PGRST116") return "The item was not found or you no longer have access to it.";
  return e.message;
}

/** First and last row of a page, 25 rows when none are asked for. */
function rangeOf(q: PageQuery): { from: number; to: number } {
  const size = Math.min(Math.max(q.pageSize ?? 25, 1), 200);
  const from = (Math.max(q.page ?? 1, 1) - 1) * size;
  return { from, to: from + size - 1 };
}

/** Columns matched by free-text resource search (kept identical in DemoRepository). */
/** A value inside an `or` filter: no sign of it is read as part of the filter. */
const quoted = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

const RESOURCE_SEARCH_COLUMNS = ["name", "resource_group", "provider_type", "region", "sku"];

const SORT_COLUMNS: Record<ResourceSortField, string> = {
  name: "name",
  providerType: "provider_type",
  resourceGroup: "resource_group",
  region: "region",
  healthState: "health_state",
  lastSeenAt: "last_seen_at",
  category: "category",
};

/** Synchronizations looked at for the newest number of each data set of a directory. */
const NUMBERED_JOBS = 30;

const JOB_SORT_COLUMNS: Record<SyncJobSortField, string> = {
  createdAt: "created_at",
  connection: "cloud_connections(display_name)",
  kind: "kind",
  trigger: "trigger",
  status: "status",
};
const REPORT_SORT_COLUMNS: Record<ReportSortField, string> = {
  generatedAt: "generated_at",
  reportType: "report_type",
  client: "clients(name)",
  period: "date_from",
  format: "format",
};

const LIST_COLUMNS =
  "id, client_id, connection_id, subscription_id, provider, external_id, name, provider_type, category, region, resource_group, sku, kind, status, health_state, health_checked_at, tags, project_id, project_source, environment_id, environment_source, first_seen_at, last_seen_at, last_synced_at, deleted_at, missing_since, metrics_status, metrics_attempted_at, metrics_collected_at";

export class LiveRepository implements EstateRepository {
  readonly mode = "live" as const;
  private profileCache = new Map<string, string>();

  constructor(
    private readonly db: Db,
    private readonly orgId: string,
    private readonly userId: string,
  ) {}

  // ------------------------------------------------------------------ helpers
  private async actorLabels(ids: readonly (string | null)[]): Promise<Map<string, string>> {
    const missing = [...new Set(ids.filter((x): x is string => !!x && !this.profileCache.has(x)))];
    if (missing.length) {
      for (const p of await this.profiles(missing))
        this.profileCache.set(p.id, p.full_name || p.email);
    }
    return this.profileCache;
  }

  /** Profiles by id, in requests whose address stays short enough for any number of them. */
  private async profiles(ids: readonly string[]) {
    const parts = await Promise.all(
      lookupParts(ids, 200).map(async (part) =>
        check(await this.db.from("profiles").select("id, full_name, email").in("id", part)),
      ),
    );
    return parts.flat();
  }

  // ------------------------------------------------------------------ reference data
  async listClients(opts?: { includeArchived?: boolean }) {
    const rows = await readSteady(
      "Clients",
      (from, to) => {
        let q = this.db.from("clients").select("*").eq("organization_id", this.orgId);
        if (!opts?.includeArchived) q = q.is("archived_at", null);
        return q.order("name").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toClient);
  }

  async listConnections(clientId?: string | null) {
    const rows = await readSteady(
      "Connections",
      (from, to) => {
        let q = this.db
          .from("cloud_connections")
          .select("*")
          .eq("organization_id", this.orgId)
          .neq("provider", "microsoft_graph");
        if (clientId) q = q.eq("client_id", clientId);
        return q.order("display_name").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toConnection);
  }

  // ------------------------------------------------------------------ Microsoft Entra directory
  async listGraphConnections(clientId?: string | null) {
    const rows = await readSteady(
      "Microsoft Graph connections",
      (from, to) => {
        let q = this.db
          .from("cloud_connections")
          .select("*")
          .eq("organization_id", this.orgId)
          .eq("provider", "microsoft_graph");
        if (clientId) q = q.eq("client_id", clientId);
        return q.order("display_name").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toGraphConnection);
  }

  /**
   * From the finished synchronizations of this connection that returned something. The database
   * gives the numbers only to a reader with `identity.view` for the client; without it there is
   * no row here.
   */
  async directoryReadNumbers(connectionId: string) {
    const jobs = check(
      await this.db
        .from("sync_jobs")
        .select(
          "id, finished_at, capability_results, directory_read_results!inner(capability, returned)",
        )
        .eq("organization_id", this.orgId)
        .eq("connection_id", connectionId)
        .eq("kind", "identity")
        .in("status", ["succeeded", "partial", "failed"])
        .not("finished_at", "is", null)
        .not("directory_read_results.returned", "is", null)
        .order("finished_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(NUMBERED_JOBS),
    );
    return latestNumbers(jobs.map(m.toNumberedJob));
  }

  async directoryCounts(clientId?: string | null) {
    return m.toDirectoryCounts(
      check(
        await this.db.rpc("directory_summary", {
          p_org: this.orgId,
          ...(clientId ? { p_client: clientId } : {}),
        }),
      ),
    );
  }

  async listCredentialAlerts(clientId?: string | null) {
    return m.toCredentialAlerts(
      check(
        await this.db.rpc("directory_credential_alerts", {
          p_org: this.orgId,
          ...(clientId ? { p_client: clientId } : {}),
        }),
      ),
    );
  }

  async searchDirectory(q: DirectoryQuery) {
    const size = Math.min(q.pageSize ?? 50, 1000);
    const res = await this.db.rpc("directory_search", {
      p_connection: q.connectionId,
      p_type: q.type,
      p_query: directorySearchText(q.search),
      p_filter: q.filter ?? "returned",
      p_limit: size,
      p_offset: ((q.page ?? 1) - 1) * size,
    });
    if (res.error) fail(res.error);
    const page = res.data as { total: number; rows: Record<string, unknown>[] } | null;
    return page && { total: page.total, rows: page.rows.map(m.toDirectoryObject) };
  }

  async directoryNames(clientId: string, objectIds: readonly string[]): Promise<DirectoryName[]> {
    const ids = [...new Set(objectIds.map((x) => x.toLowerCase()))];
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += 1000) batches.push(ids.slice(i, i + 1000));
    // One id can stand in several directories of the client, so a batch can answer with more rows.
    const rows = await Promise.all(
      batches.map((p_object_ids) =>
        readSteady(
          "Directory names",
          (from, to) =>
            this.db
              .rpc("directory_names", { p_client: clientId, p_object_ids })
              .order("connection_id")
              .order("object_type")
              .order("object_id")
              .range(from, to),
          fail,
        ),
      ),
    );
    return rows.flat().map((r) => ({
      connectionId: r.connection_id,
      tenantId: r.tenant_id,
      type: r.object_type as DirectoryName["type"],
      objectId: r.object_id,
      displayName: r.display_name,
      userPrincipalName: r.user_principal_name,
      subType: r.sub_type,
      lastSeenAt: r.last_seen_at,
      notReturnedSince: r.not_returned_since,
    }));
  }

  async getDirectoryObject(connectionId: string, type: DirectoryObjectType, objectId: string) {
    const row = check(
      await this.db.rpc("directory_object", {
        p_connection: connectionId,
        p_type: type,
        p_object_id: objectId,
      }),
    );
    return row ? m.toDirectoryObject(row as Record<string, unknown>) : null;
  }

  async searchApplications(search: string, limit = 8) {
    const p_query = directorySearchText(search);
    if (p_query.length < 2) return [];
    return m.toApplicationHits(
      check(
        await this.db.rpc("directory_application_search", {
          p_org: this.orgId,
          p_query,
          p_limit: limit,
        }),
      ),
    );
  }

  async directoryRelations<K extends RelationKind>(q: RelationQuery<K>) {
    const size = Math.min(q.pageSize ?? 50, 1000);
    const page = pageRows(
      await this.db.rpc("directory_relations", {
        p_connection: q.connectionId,
        p_relation: q.relation,
        ...(q.objectId ? { p_object_id: q.objectId } : {}),
        ...(q.targetId ? { p_target_id: q.targetId } : {}),
        p_query: directorySearchText(q.search),
        p_limit: size,
        p_offset: ((q.page ?? 1) - 1) * size,
      }),
    );
    return (
      page && { total: page.total, rows: page.rows.map((r) => m.toRelationRow(q.relation, r)) }
    );
  }

  async azureIdentities(clientId: string, resourceIds: readonly string[]) {
    const ids = [...new Set(resourceIds.map((x) => x.toLowerCase()))];
    const out: AzureIdentity[] = [];
    for (let i = 0; i < ids.length; i += 1000)
      out.push(
        ...m.toAzureIdentities(
          check(
            await this.db.rpc("directory_azure_identities", {
              p_client: clientId,
              p_resource_ids: ids.slice(i, i + 1000),
            }),
          ),
        ),
      );
    return out;
  }

  async directoryChecks(clientId?: string | null) {
    return m.toDirectoryChecks(
      check(
        await this.db.rpc("directory_checks", {
          p_org: this.orgId,
          ...(clientId ? { p_client: clientId } : {}),
        }),
      ),
    );
  }

  async expiredApplications(q: { clientId?: string | null; page: number; pageSize: number }) {
    const page = pageRows(
      await this.db.rpc("directory_expired_applications", {
        p_org: this.orgId,
        ...(q.clientId ? { p_client: q.clientId } : {}),
        p_limit: q.pageSize,
        p_offset: (q.page - 1) * q.pageSize,
      }),
    )!;
    return { total: page.total, rows: page.rows.map(m.toDirectoryObject) };
  }

  async directoryFindings(q: DirectoryFindingQuery) {
    const size = Math.min(q.pageSize ?? 50, 500);
    const page = pageRows(
      await this.db.rpc("directory_findings", {
        p_org: this.orgId,
        p_check: q.check,
        ...(q.clientId ? { p_client: q.clientId } : {}),
        ...(q.connectionId ? { p_connection: q.connectionId } : {}),
        p_limit: size,
        p_offset: ((q.page ?? 1) - 1) * size,
      }),
    )!;
    return { total: page.total, rows: page.rows.map((r) => m.toDirectoryFinding(q.check, r)) };
  }

  async listDirectoryChanges(q: DirectoryChangeQuery) {
    const size = Math.min(q.pageSize ?? 50, 1000);
    const page = pageRows(
      await this.db.rpc("directory_change_list", {
        p_org: this.orgId,
        ...(q.clientId ? { p_client: q.clientId } : {}),
        ...(q.connectionId ? { p_connection: q.connectionId } : {}),
        ...(q.area ? { p_area: q.area } : {}),
        ...(q.action ? { p_action: q.action } : {}),
        ...(q.objectId ? { p_object_id: q.objectId } : {}),
        ...(q.highImpact ? { p_high_impact: true } : {}),
        ...(q.from ? { p_from: `${q.from}T00:00:00Z` } : {}),
        ...(q.to ? { p_to: `${addDays(q.to, 1)}T00:00:00Z` } : {}),
        p_query: directorySearchText(q.search),
        p_limit: size,
        p_offset: ((q.page ?? 1) - 1) * size,
      }),
    )!;
    return { total: page.total, rows: page.rows.map(m.toDirectoryChange) };
  }

  async listSubscriptions(clientId?: string | null) {
    const rows = await readSteady(
      "Subscriptions",
      (from, to) => {
        let q = this.db.from("cloud_subscriptions").select("*").eq("organization_id", this.orgId);
        if (clientId) q = q.eq("client_id", clientId);
        return q.order("display_name").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toSubscription);
  }

  async listEnvironments() {
    const rows = await readSteady(
      "Environments",
      (from, to) =>
        this.db
          .from("environments")
          .select("*")
          .eq("organization_id", this.orgId)
          .order("sort_order")
          .order("id")
          .range(from, to),
      fail,
    );
    return rows.map(m.toEnvironment);
  }

  async listProjects(clientId?: string | null) {
    const rows = await readSteady(
      "Projects",
      (from, to) => {
        let q = this.db
          .from("projects")
          .select("*")
          .eq("organization_id", this.orgId)
          .is("archived_at", null);
        if (clientId) q = q.eq("client_id", clientId);
        return q.order("name").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toProject);
  }

  // ------------------------------------------------------------------ inventory
  async listResources(query: ResourceQuery): Promise<Page<Resource>> {
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 500);
    const page = Math.max(query.page ?? 1, 1);
    let q = this.db
      .from("resources")
      .select(query.withProperties ? "*" : LIST_COLUMNS, { count: "exact" })
      .eq("organization_id", this.orgId);
    if (query.ids) q = q.in("id", query.ids.slice(0, 500));
    if (query.externalKeys)
      q = q.in(
        "external_id_key",
        query.externalKeys.slice(0, 100).map((k) => k.toLowerCase()),
      );
    if (!query.includeDeleted) q = q.is("deleted_at", null);
    if (query.clientId) q = q.eq("client_id", query.clientId);
    if (query.subscriptionId) q = q.eq("subscription_id", query.subscriptionId);
    if (query.categories?.length) q = q.in("category", [...query.categories]);
    if (query.providerTypes?.length) q = q.in("provider_type", [...query.providerTypes]);
    if (query.healthStates?.length) q = q.in("health_state", [...query.healthStates]);
    if (query.healthReported) q = q.not("health_checked_at", "is", null);
    if (query.regions?.length) {
      const regions = query.regions.filter((r) => r !== "(none)");
      q = query.regions.includes("(none)")
        ? q.or(
            `region.is.null${regions.length ? `,region.in.(${regions.map(sanitizeSearch).join(",")})` : ""}`,
          )
        : q.in("region", regions);
    }
    if (query.resourceGroups?.length) {
      // resource groups are case-insensitive in Azure; the facet values are lower-cased
      const groups = query.resourceGroups.map(sanitizeSearch).filter(Boolean);
      q = q.or(
        groups
          .map((g) => (g === "(none)" ? "resource_group.is.null" : `resource_group.ilike.${g}`))
          .join(","),
      );
    }
    for (const [column, values] of [
      ["environment_id", query.environmentIds],
      ["project_id", query.projectIds],
    ] as const) {
      if (!values?.length) continue;
      const ids = values.filter((v) => v !== UNASSIGNED);
      const parts = [
        ...(values.includes(UNASSIGNED) ? [`${column}.is.null`] : []),
        ...(ids.length ? [`${column}.in.(${ids.join(",")})`] : []),
      ];
      q = q.or(parts.join(","));
    }
    if (query.tag?.key) {
      const key = sanitizeSearch(query.tag.key);
      q = query.tag.value
        ? q.contains("tags", { [key]: query.tag.value })
        : q.not(`tags->>${key}`, "is", null);
    }
    const search = sanitizeSearch(query.search);
    if (search) {
      q = q.or(RESOURCE_SEARCH_COLUMNS.map((c) => `${c}.ilike.*${search}*`).join(","));
    }
    const sort = query.sort ?? { field: "name", direction: "asc" };
    q = q
      .order(SORT_COLUMNS[sort.field], { ascending: sort.direction === "asc", nullsFirst: false })
      .order("id");
    const res = await q.range((page - 1) * pageSize, page * pageSize - 1);
    return pageOf(
      { ...res, data: res.data as Database["public"]["Tables"]["resources"]["Row"][] | null },
      m.toResource,
    );
  }

  async getResource(id: string) {
    const row = check(await this.db.from("resources").select("*").eq("id", id).maybeSingle());
    return row ? m.toResource(row) : null;
  }

  async resourceFacets(clientId?: string | null, refine: FacetRefinement = {}): Promise<Facet[]> {
    const rows = await readSteady(
      "Inventory filters",
      (from, to) =>
        this.db
          .rpc("inventory_facets", {
            p_org: this.orgId,
            p_client: clientId ?? undefined,
            p_subscription: refine.subscriptionId ?? undefined,
            p_project: refine.projectId ?? undefined,
            p_environment: refine.environmentId ?? undefined,
          })
          .order("facet")
          .order("value")
          .range(from, to),
      fail,
    );
    return rows.map((r) => ({
      facet: r.facet as Facet["facet"],
      value: r.value,
      count: Number(r.count),
    }));
  }

  async getTopology(scope: { clientId: string; subscriptionId?: string | null }) {
    const resources = (
      (await readAll(
        "Topology resources",
        (from, to) => {
          let q = this.db
            .from("resources")
            .select(LIST_COLUMNS)
            .eq("organization_id", this.orgId)
            .eq("client_id", scope.clientId)
            .is("deleted_at", null);
          if (scope.subscriptionId) q = q.eq("subscription_id", scope.subscriptionId);
          return q.order("id").range(from, to);
        },
        fail,
      )) as unknown as Database["public"]["Tables"]["resources"]["Row"][]
    ).map(m.toResource);
    const ids = new Set(resources.map((r) => r.id));
    const rels = (
      await readAll(
        "Topology relationships",
        (from, to) =>
          this.db
            .from("resource_relationships")
            .select("*")
            .eq("organization_id", this.orgId)
            .eq("client_id", scope.clientId)
            .order("id")
            .range(from, to),
        fail,
      )
    ).map(m.toRelationship);
    return {
      resources,
      relationships: rels.filter((r) => ids.has(r.sourceId) && ids.has(r.targetId)),
    };
  }

  async listRelationshipsFor(resourceId: string) {
    const relationships = (
      await readSteady(
        "Relationships",
        (from, to) =>
          this.db
            .from("resource_relationships")
            .select("*")
            .or(`source_resource_id.eq.${resourceId},target_resource_id.eq.${resourceId}`)
            .order("id")
            .range(from, to),
        fail,
      )
    ).map(m.toRelationship);
    const ids = [...new Set(relationships.flatMap((r) => [r.sourceId, r.targetId]))].filter(
      (x) => x !== resourceId,
    );
    const related = await Promise.all(
      lookupParts(ids, 200).map(async (part) =>
        (
          check(
            await this.db.from("resources").select(LIST_COLUMNS).in("id", part),
          ) as unknown as Database["public"]["Tables"]["resources"]["Row"][]
        ).map(m.toResource),
      ),
    );
    return { relationships, related: related.flat() };
  }

  // ------------------------------------------------------------------ costs & budgets
  async costSummary(q: CostSummaryQuery): Promise<CostRow[]> {
    // Ordered by (key, currency), a total order: every group is read (F-502).
    const rows = await readAll(
      "Cost summary",
      (from, to) =>
        this.db
          .rpc("cost_summary", {
            p_org: this.orgId,
            p_from: q.from,
            p_to: q.to,
            p_group: q.groupBy,
            p_client: q.clientId ?? undefined,
            p_subscription: q.subscriptionId ?? undefined,
            p_project: q.projectId ?? undefined,
            p_environment: q.environmentId ?? undefined,
          })
          .range(from, to),
      fail,
    );
    return rows.map((r) => ({
      key: r.key,
      label: r.label,
      currency: r.currency,
      amount: Number(r.amount),
      resourceCount: Number(r.resource_count),
    }));
  }

  async resourceDailyCosts(resourceId: string, from: string, to: string): Promise<CostRow[]> {
    // Summed in the database per day and currency (exact numeric), so the result has at
    // most one row per day and currency however many cost records exist (F-502).
    const rows = await readAll(
      "Resource daily costs",
      (f, t) =>
        this.db
          .rpc("resource_daily_costs", { p_resource: resourceId, p_from: from, p_to: to })
          .range(f, t),
      fail,
    );
    return rows.map((r) => ({
      key: r.usage_date,
      label: null,
      currency: r.currency,
      amount: Number(r.amount),
      resourceCount: 1,
    }));
  }

  async listBudgets(clientId?: string | null) {
    const rows = await readSteady(
      "Budgets",
      (from, to) => {
        let q = this.db.from("budgets").select("*").eq("organization_id", this.orgId);
        if (clientId) q = q.eq("client_id", clientId);
        return q.order("name").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toBudget);
  }

  async listBudgetAlerts(budgetId?: string | null) {
    const rows = await readAll(
      "Budget alerts",
      (from, to) => {
        let q = this.db.from("budget_alerts").select("*").eq("organization_id", this.orgId);
        if (budgetId) q = q.eq("budget_id", budgetId);
        return q.order("triggered_at", { ascending: false }).order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toBudgetAlert);
  }

  async saveBudget(input: BudgetInput): Promise<Budget> {
    if (input.id) {
      const row = check(
        await this.db
          .from("budgets")
          .update({
            name: input.name,
            amount: input.amount,
            currency: input.currency,
            period: input.period,
            thresholds: input.thresholds,
            active: input.active,
          })
          .eq("id", input.id)
          .select("*")
          .single(),
      );
      return m.toBudget(row);
    }
    const row = check(
      await this.db
        .from("budgets")
        .insert({
          organization_id: this.orgId,
          client_id: input.clientId,
          scope_type: input.scopeType,
          subscription_id: input.subscriptionId,
          project_id: input.projectId,
          environment_id: input.environmentId,
          name: input.name,
          amount: input.amount,
          currency: input.currency,
          period: input.period,
          thresholds: input.thresholds,
          active: input.active,
          created_by: this.userId,
        })
        .select("*")
        .single(),
    );
    return m.toBudget(row);
  }

  async deleteBudget(id: string) {
    checkAffected(await this.db.from("budgets").delete().eq("id", id).select("id"), "The budget");
  }

  // ------------------------------------------------------------------ security
  async listFindings(q: FindingQuery) {
    const rows = await readAll(
      "Security findings",
      (from, to) => {
        let query = this.db.from("security_findings").select("*").eq("organization_id", this.orgId);
        if (q.clientId) query = query.eq("client_id", q.clientId);
        if (q.resourceId) query = query.eq("resource_id", q.resourceId);
        if (q.statuses?.length) query = query.in("status", [...q.statuses]);
        if (q.severities?.length) query = query.in("severity", [...q.severities]);
        if (q.sources?.length) query = query.in("source", [...q.sources]);
        const view = q.view ?? "current";
        if (view === "current") query = query.eq("is_current", true);
        else if (view === "archived") query = query.not("retired_at", "is", null);
        else if (view === "closed_in_microsoft")
          query = query.is("retired_at", null).eq("provider_status", "Healthy");
        else if (view === "not_returned")
          query = query
            .is("retired_at", null)
            .eq("is_current", false)
            .eq("provider_status", "Unhealthy");
        return query.order("last_observed_at", { ascending: false }).order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toFinding);
  }

  async listSecureScores(clientId: string | null) {
    const rows = await readAll(
      "Secure Scores",
      (from, to) => {
        let query = this.db.from("secure_scores").select("*").eq("organization_id", this.orgId);
        if (clientId) query = query.eq("client_id", clientId);
        return query.order("subscription_id").order("score_name").range(from, to);
      },
      fail,
    );
    return rows.map(m.toSecureScore);
  }

  async getFindingHistory(findingId: string): Promise<HistoryEntry[]> {
    const rows = await readAll(
      "History of the finding",
      (from, to) =>
        this.db
          .from("security_finding_history")
          .select("*")
          .eq("finding_id", findingId)
          .order("created_at")
          .order("id")
          .range(from, to),
      fail,
    );
    const labels = await this.actorLabels(rows.map((r) => r.actor_id));
    return rows.map((r) =>
      m.toHistory(
        r,
        r.actor_id
          ? (labels.get(r.actor_id) ?? "Former member")
          : r.event_type === "auto_resolved" ||
              r.event_type === "detected" ||
              r.event_type === "provider_state" ||
              r.event_type === "retired"
            ? "CloudLedger"
            : null,
      ),
    );
  }

  async updateFinding(findingId: string, update: FindingUpdate) {
    const patch: Database["public"]["Tables"]["security_findings"]["Update"] = {};
    if (update.status) patch.status = update.status;
    if (update.assignedTo !== undefined) patch.assigned_to = update.assignedTo;
    if (Object.keys(patch).length)
      check(
        await this.db
          .from("security_findings")
          .update(patch)
          .eq("id", findingId)
          .select("id")
          .single(),
      );
    if (update.note) {
      const f = check(
        await this.db
          .from("security_findings")
          .select("organization_id, client_id")
          .eq("id", findingId)
          .single(),
      );
      check(
        await this.db.from("security_finding_history").insert({
          organization_id: f.organization_id,
          client_id: f.client_id,
          finding_id: findingId,
          event_type: "note",
          note: update.note.slice(0, 2000),
          actor_id: this.userId,
        }),
      );
    }
  }

  // ------------------------------------------------------------------ recommendations
  async listRecommendations(q: RecommendationQuery) {
    // Every matching recommendation is read (F-531): reports count and total all of them.
    const rows = await readAll(
      "Recommendations",
      (from, to) => {
        let query = this.db
          .from("recommendations")
          .select(m.RECOMMENDATION_SELECT)
          .eq("organization_id", this.orgId);
        if (q.clientId) query = query.eq("client_id", q.clientId);
        if (q.resourceId) query = query.eq("resource_id", q.resourceId);
        if (q.statuses?.length) query = query.in("status", [...q.statuses]);
        if (q.categories?.length) query = query.in("category", [...q.categories]);
        if (q.impacts?.length) query = query.in("priority", [...q.impacts]);
        if (q.providerIdentity) query = query.eq("provider_identity", q.providerIdentity);
        const view = q.view ?? (q.providerIdentity ? "all" : "current");
        if (view === "current") query = query.eq("is_current", true);
        else if (view === "archived") query = query.not("retired_at", "is", null);
        else if (view === "closed_in_microsoft")
          query = query.is("retired_at", null).in("provider_status", [...ADVISOR_CLOSED_STATUSES]);
        else if (view === "not_returned")
          query = query
            .is("retired_at", null)
            .eq("is_current", false)
            .or("provider_status.is.null,provider_status.in.(New,InProgress)");
        return query.order("first_detected_at", { ascending: false }).order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toRecommendation);
  }

  async getRecommendationHistory(id: string): Promise<HistoryEntry[]> {
    const rows = await readAll(
      "History of the recommendation",
      (from, to) =>
        this.db
          .from("recommendation_history")
          .select("*")
          .eq("recommendation_id", id)
          .order("created_at")
          .order("id")
          .range(from, to),
      fail,
    );
    const labels = await this.actorLabels(rows.map((r) => r.actor_id));
    return rows.map((r) =>
      m.toHistory(r, r.actor_id ? (labels.get(r.actor_id) ?? "Former member") : "CloudLedger"),
    );
  }

  async updateRecommendation(id: string, update: RecommendationUpdate) {
    const patch: Database["public"]["Tables"]["recommendations"]["Update"] = {};
    if (update.status) patch.status = update.status;
    if (update.assignedTo !== undefined) patch.assigned_to = update.assignedTo;
    if (Object.keys(patch).length)
      check(await this.db.from("recommendations").update(patch).eq("id", id).select("id").single());
    if (update.note) {
      const r = check(
        await this.db
          .from("recommendations")
          .select("organization_id, client_id")
          .eq("id", id)
          .single(),
      );
      check(
        await this.db.from("recommendation_history").insert({
          organization_id: r.organization_id,
          client_id: r.client_id,
          recommendation_id: id,
          event_type: "note",
          note: update.note.slice(0, 2000),
          actor_id: this.userId,
        }),
      );
    }
  }

  // ------------------------------------------------------------------ monitoring
  async getMetrics(q: MetricQuery) {
    const rows = await readAll(
      "Metrics",
      (from, to) =>
        this.db
          .from("metric_records")
          .select("resource_id, metric, granularity, bucket_start, value")
          .eq("resource_id", q.resourceId)
          .in("metric", [...q.metrics])
          .eq("granularity", q.granularity)
          .gte("bucket_start", q.from)
          .lte("bucket_start", q.to)
          .order("bucket_start")
          .order("metric")
          .range(from, to),
      fail,
    );
    return rows.map(m.toMetric);
  }

  async latestMetricTimes(clientId?: string | null) {
    // The latest daily bucket per resource over the last 7 days, aggregated in the database
    // (F-502: a raw scan stopped at 1,000 metric records); enough for coverage and staleness.
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const rows = await readAll(
      "Metric coverage",
      (from, to) =>
        this.db
          .rpc("latest_metric_times", {
            p_org: this.orgId,
            p_since: since,
            p_client: clientId ?? undefined,
          })
          .range(from, to),
      fail,
    );
    return new Map(rows.map((r) => [r.resource_id, r.bucket_start]));
  }

  async listHealthEvents(q: HealthEventQuery) {
    const rows = (from: number, to: number) => {
      let query = this.db
        .from("health_events")
        .select("*")
        .eq("organization_id", this.orgId)
        .order("started_at", { ascending: false })
        .order("id")
        .range(from, to);
      if (q.clientId) query = query.eq("client_id", q.clientId);
      if (q.resourceId) query = query.eq("resource_id", q.resourceId);
      if (q.activeOnly)
        query = query
          .is("resolved_at", null)
          .or("source.neq.service_health,health_state.neq.available");
      return query;
    };
    // Without a limit the list is complete: a cut one would count too few events.
    return (
      q.limit ? check(await rows(0, q.limit - 1)) : await readAll("Health events", rows, fail)
    ).map(m.toHealthEvent);
  }

  // ------------------------------------------------------------------ changes
  async listChanges(q: ChangeQuery) {
    const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 500);
    const page = Math.max(q.page ?? 1, 1);
    const sub = q.scope?.subscriptionId ?? null;
    const project = q.scope?.projectId ?? null;
    const env = q.scope?.environmentId ?? null;
    const scoped = !!(sub || project || env);
    // A scoped list joins the changed resource (inner join: changes without a resource are
    // outside a subscription / project / environment scope).
    let query = this.db
      .from("resource_changes")
      .select(
        // The embedded columns are only filtered on, never read: typed as the plain row.
        (scoped ? "*, resources!inner(subscription_id, project_id, environment_id)" : "*") as "*",
        { count: "exact" },
      )
      .eq("organization_id", this.orgId);
    if (q.clientId) query = query.eq("client_id", q.clientId);
    if (q.resourceId) query = query.eq("resource_id", q.resourceId);
    if (sub) query = query.eq("resources.subscription_id", sub);
    if (project) query = query.eq("resources.project_id", project);
    if (env) query = query.eq("resources.environment_id", env);
    if (q.changeTypes?.length) query = query.in("change_type", [...q.changeTypes]);
    if (q.from) query = query.gte("detected_at", `${q.from}T00:00:00Z`);
    if (q.to) query = query.lte("detected_at", `${q.to}T23:59:59.999Z`);
    const search = sanitizeSearch(q.search);
    if (search)
      query = query.or(
        ["resource_name", "summary", "actor"].map((c) => `${c}.ilike.*${search}*`).join(","),
      );
    const res = await query
      .order("detected_at", { ascending: false })
      // One synchronization writes many changes with the same time: without a second key a row
      // could stand on two pages, or on none.
      .order("id")
      .range((page - 1) * pageSize, page * pageSize - 1);
    return pageOf(res, m.toChange);
  }

  async listActivityLog(q: ActivityQuery) {
    const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 500);
    const page = Math.max(q.page ?? 1, 1);
    let query = this.db
      .from("provider_activity_events")
      .select("*", { count: "exact" })
      .eq("organization_id", this.orgId);
    if (q.clientId) query = query.eq("client_id", q.clientId);
    if (q.resourceId) query = query.eq("resource_id", q.resourceId);
    if (q.subscriptionId) query = query.eq("subscription_id", q.subscriptionId);
    if (q.from) query = query.gte("event_time", `${q.from}T00:00:00Z`);
    if (q.to) query = query.lte("event_time", `${q.to}T23:59:59.999Z`);
    const search = sanitizeSearch(q.search);
    if (search)
      query = query.or(
        ["operation_name", "caller", "resource_external_id", "correlation_id"]
          .map((c) => `${c}.ilike.*${search}*`)
          .join(","),
      );
    const res = await query
      .order("event_time", { ascending: false })
      .order("id")
      .range((page - 1) * pageSize, page * pageSize - 1);
    return pageOf(res, m.toActivityLogEntry);
  }

  // ------------------------------------------------------------------ C2–C6 records
  async listProviderRecords(q: ProviderRecordQuery) {
    if (q.sources.length === 0) return [];
    const view = q.view ?? "current";
    const rows = await readAll(
      "Microsoft records",
      (from, to) => {
        let query = this.db
          .from("provider_records")
          .select("*")
          .eq("organization_id", this.orgId)
          .in("source", [...q.sources]);
        if (q.clientId) query = query.eq("client_id", q.clientId);
        if (q.subscriptionId) query = query.eq("subscription_id", q.subscriptionId);
        if (q.resourceKey) query = query.eq("resource_key", q.resourceKey.toLowerCase());
        if (view === "current") query = query.is("not_returned_since", null);
        if (view === "not_returned") query = query.not("not_returned_since", "is", null);
        if (q.from) query = query.gte("provider_time", `${q.from}T00:00:00Z`);
        if (q.to) query = query.lte("provider_time", `${q.to}T23:59:59.999Z`);
        return query
          .order("provider_time", { ascending: false, nullsFirst: false })
          .order("id")
          .range(from, to);
      },
      fail,
    );
    return rows.map(m.toProviderRecord);
  }

  async listCostForecast(clientId: string | null) {
    const rows = await readAll(
      "Forecast",
      (from, to) => {
        let query = this.db.from("cost_forecasts").select("*").eq("organization_id", this.orgId);
        if (clientId) query = query.eq("client_id", clientId);
        return query.order("usage_date").order("id").range(from, to);
      },
      fail,
    );
    return rows.map(m.toForecastPoint);
  }

  async listMonitorAlerts(q: AlertQuery) {
    const view = q.view ?? "current";
    const rows = await readAll(
      "Azure Monitor alerts",
      (from, to) => {
        let query = this.db.from("monitor_alerts").select("*").eq("organization_id", this.orgId);
        if (q.clientId) query = query.eq("client_id", q.clientId);
        if (q.resourceKey) query = query.eq("target_resource_key", q.resourceKey.toLowerCase());
        if (q.statuses?.length) query = query.in("status", [...q.statuses]);
        if (view === "current") query = query.is("not_returned_since", null);
        if (view === "not_returned") query = query.not("not_returned_since", "is", null);
        return query
          .order("started_at", { ascending: false, nullsFirst: false })
          .order("id")
          .range(from, to);
      },
      fail,
    );
    return rows.map(m.toMonitorAlert);
  }

  async getMonitorAlertHistory(alertId: string): Promise<HistoryEntry[]> {
    const rows = await readAll(
      "History of the alert",
      (from, to) =>
        this.db
          .from("monitor_alert_history")
          .select("*")
          .eq("alert_id", alertId)
          .order("created_at")
          .order("id")
          .range(from, to),
      fail,
    );
    const labels = await this.actorLabels(rows.map((r) => r.actor_id));
    return rows.map((r) =>
      m.toHistory(
        r,
        r.actor_id
          ? (labels.get(r.actor_id) ?? "Former member")
          : r.event_type === "detected" || r.event_type === "provider_state"
            ? "Azure Monitor (via synchronization)"
            : null,
      ),
    );
  }

  async updateMonitorAlert(alertId: string, update: AlertUpdate) {
    const patch: Database["public"]["Tables"]["monitor_alerts"]["Update"] = {};
    if (update.status) patch.status = update.status;
    if (update.assignedTo !== undefined) patch.assigned_to = update.assignedTo;
    if (Object.keys(patch).length)
      check(
        await this.db.from("monitor_alerts").update(patch).eq("id", alertId).select("id").single(),
      );
    if (update.note) {
      const a = check(
        await this.db
          .from("monitor_alerts")
          .select("organization_id, client_id")
          .eq("id", alertId)
          .single(),
      );
      check(
        await this.db.from("monitor_alert_history").insert({
          organization_id: a.organization_id,
          client_id: a.client_id,
          alert_id: alertId,
          event_type: "note",
          note: update.note.slice(0, 2000),
          actor_id: this.userId,
        }),
      );
    }
  }

  // ------------------------------------------------------------------ synchronization
  async listSyncJobs(q: SyncJobQuery) {
    const { from, to } = rangeOf(q);
    const sort = q.sort ?? { field: "createdAt", direction: "desc" };
    let query = this.db
      .from("sync_jobs")
      // The embedded name is only sorted by, never read: typed as the plain row.
      .select((sort.field === "connection" ? "*, cloud_connections(display_name)" : "*") as "*", {
        count: "exact",
      })
      .eq("organization_id", this.orgId);
    if (q.clientId) query = query.eq("client_id", q.clientId);
    if (q.connectionId) query = query.eq("connection_id", q.connectionId);
    if (q.statuses?.length) query = query.in("status", [...q.statuses]);
    if (q.kinds?.length) query = query.in("kind", [...q.kinds]);
    return pageOf(
      await query
        .order(JOB_SORT_COLUMNS[sort.field], { ascending: sort.direction === "asc" })
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
      m.toSyncJob,
    );
  }

  async getSyncStates(clientId?: string | null) {
    return m.toSyncStateOverview(
      check(
        await this.db.rpc("connection_sync_states", {
          p_org: this.orgId,
          ...(clientId ? { p_client: clientId } : {}),
        }),
      ),
    );
  }

  async requestSync(connectionId: string, kind: "full" | "validate" = "full") {
    return check(
      await this.db.rpc("request_sync", { p_connection_id: connectionId, p_kind: kind }),
    );
  }

  async chooseSubscriptions(input: SubscriptionChoiceInput) {
    check(
      await this.db.rpc("choose_subscriptions", {
        p_connection_id: input.connectionId,
        p_seen: input.seen,
        p_seen_new_subscriptions: input.seenNewSubscriptions,
        p_monitored: [...input.monitored],
        p_new_subscriptions: input.newSubscriptions,
      }),
    );
  }

  // ------------------------------------------------------------------ governance & classification
  async listPolicies() {
    const rows = await readSteady(
      "Tag policies",
      (from, to) =>
        this.db
          .from("governance_policies")
          .select("*")
          .eq("organization_id", this.orgId)
          .order("id")
          .range(from, to),
      fail,
    );
    return rows.map(m.toPolicy);
  }

  async savePolicy(input: PolicyInput) {
    const values = {
      required_tags: input.requiredTags
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20),
      require_environment: input.requireEnvironment,
      require_project: input.requireProject,
      require_budget: input.requireBudget,
      enabled: input.enabled,
      updated_by: this.userId,
    };
    if (input.id)
      checkAffected(
        await this.db.from("governance_policies").update(values).eq("id", input.id).select("id"),
        "The policy",
      );
    else
      check(
        await this.db
          .from("governance_policies")
          .insert({ ...values, organization_id: this.orgId, client_id: input.clientId }),
      );
  }

  async listClassificationRules() {
    const rows = await readSteady(
      "Classification rules",
      (from, to) =>
        this.db
          .from("classification_rules")
          .select("*")
          .eq("organization_id", this.orgId)
          .order("priority")
          .order("id")
          .range(from, to),
      fail,
    );
    return rows.map(m.toRule);
  }

  async saveClassificationRule(input: ClassificationRuleInput) {
    const values = {
      name: input.name,
      match_type: input.matchType,
      match_key: input.matchType === "tag" ? input.matchKey : null,
      match_value: input.matchValue,
      project_id: input.projectId,
      environment_id: input.environmentId,
      priority: input.priority,
      enabled: input.enabled,
    };
    if (input.id)
      checkAffected(
        await this.db.from("classification_rules").update(values).eq("id", input.id).select("id"),
        "The rule",
      );
    else
      check(
        await this.db
          .from("classification_rules")
          .insert({ ...values, organization_id: this.orgId, client_id: input.clientId }),
      );
  }

  async deleteClassificationRule(id: string) {
    checkAffected(
      await this.db.from("classification_rules").delete().eq("id", id).select("id"),
      "The rule",
    );
  }

  async applyClassification(
    assignments: { id: string; project_id: string | null; environment_id: string | null }[],
  ) {
    return Number(
      check(
        await this.db.rpc("apply_classification", {
          p_assignments: assignments as unknown as Json,
        }),
      ),
    );
  }

  async setResourceClassification(
    resourceId: string,
    patch: { projectId?: string | null; environmentId?: string | null },
  ) {
    const values: Database["public"]["Tables"]["resources"]["Update"] = {};
    if (patch.projectId !== undefined) {
      values.project_id = patch.projectId;
      values.project_source = patch.projectId ? "manual" : "none";
    }
    if (patch.environmentId !== undefined) {
      values.environment_id = patch.environmentId;
      values.environment_source = patch.environmentId ? "manual" : "none";
    }
    check(
      await this.db.from("resources").update(values).eq("id", resourceId).select("id").single(),
    );
  }

  // ------------------------------------------------------------------ clients & projects
  async saveClient(input: ClientInput): Promise<Client> {
    const values = {
      name: input.name,
      description: input.description,
      industry: input.industry,
      color: input.color,
      contact_name: input.contactName,
      contact_email: input.contactEmail,
      contact_phone: input.contactPhone,
      website: input.website,
      tags: input.tags,
      notes: input.notes,
    };
    const res = input.id
      ? await this.db.from("clients").update(values).eq("id", input.id).select("*").single()
      : await this.db
          .from("clients")
          .insert({ ...values, organization_id: this.orgId, created_by: this.userId })
          .select("*")
          .single();
    return m.toClient(check(res));
  }

  async archiveClient(id: string, archived: boolean) {
    checkAffected(
      await this.db
        .from("clients")
        .update({ archived_at: archived ? new Date().toISOString() : null })
        .eq("id", id)
        .select("id"),
      "The client",
    );
  }

  async saveProject(input: ProjectInput): Promise<Project> {
    const values = {
      name: input.name,
      description: input.description,
      owner_name: input.ownerName,
      color: input.color,
    };
    const res = input.id
      ? await this.db.from("projects").update(values).eq("id", input.id).select("*").single()
      : await this.db
          .from("projects")
          .insert({ ...values, organization_id: this.orgId, client_id: input.clientId })
          .select("*")
          .single();
    return m.toProject(check(res));
  }

  // ------------------------------------------------------------------ notifications
  async listNotifications(q: NotificationQuery = {}) {
    const { from, to } = rangeOf(q);
    let query = this.db
      .from("notifications")
      .select("*", { count: "exact" })
      .eq("organization_id", this.orgId)
      .eq("user_id", this.userId);
    if (q.unreadOnly) query = query.is("read_at", null);
    if (q.categories?.length) query = query.in("category", [...q.categories]);
    return pageOf(
      await query.order("created_at", { ascending: false }).order("id").range(from, to),
      m.toNotification,
    );
  }

  async markNotificationsRead(ids: readonly string[] | "all") {
    let q = this.db
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("organization_id", this.orgId)
      .eq("user_id", this.userId)
      .is("read_at", null);
    if (ids !== "all") {
      if (ids.length === 0) return;
      q = q.in("id", [...ids]);
    }
    check(await q);
  }

  async getNotificationPreferences(): Promise<NotificationPreference[]> {
    return check(
      await this.db
        .from("notification_preferences")
        .select("*")
        .eq("organization_id", this.orgId)
        .eq("user_id", this.userId),
    ).map(m.toPreference);
  }

  async saveNotificationPreferences(prefs: readonly NotificationPreference[]) {
    check(
      await this.db.from("notification_preferences").upsert(
        prefs.map((p) => ({
          organization_id: this.orgId,
          user_id: this.userId,
          category: p.category,
          in_app: p.inApp,
          email: p.email,
        })),
        { onConflict: "user_id,organization_id,category" },
      ),
    );
  }

  // ------------------------------------------------------------------ audit & reports
  async listAuditLogs(q: AuditQuery) {
    const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 200);
    const page = Math.max(q.page ?? 1, 1);
    let query = this.db
      .from("audit_logs")
      .select("*", { count: "exact" })
      .eq("organization_id", this.orgId);
    if (q.clientId) {
      const id = quoted(q.clientId);
      query = query.or(`client_id.eq.${id},and(target_type.eq.client,target_id.eq.${id})`);
    }
    if (q.action) query = query.eq("action", q.action);
    const res = await query
      .order("created_at", { ascending: false })
      .order("id")
      .range((page - 1) * pageSize, page * pageSize - 1);
    return pageOf(res, m.toAudit);
  }

  // ------------------------------------------------------------------ saved views
  async listSavedViews(page: SavedViewPage) {
    const rows = await readSteady(
      "Saved views",
      (from, to) =>
        this.db
          .from("saved_views")
          .select("*")
          .eq("organization_id", this.orgId)
          .eq("user_id", this.userId)
          .eq("page", page)
          .order("name")
          .order("id")
          .range(from, to),
      fail,
    );
    return rows.map(m.toSavedView);
  }

  async createSavedView(input: { page: SavedViewPage; name: string; state: unknown }) {
    return m.toSavedView(
      check(
        await this.db
          .from("saved_views")
          .insert({
            organization_id: this.orgId,
            user_id: this.userId,
            page: input.page,
            name: input.name,
            state: input.state as NonNullable<Json>,
          })
          .select("*")
          .single(),
      ),
    );
  }

  async updateSavedView(id: string, patch: { name?: string; state?: unknown }) {
    const rows = check(
      await this.db
        .from("saved_views")
        .update({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.state !== undefined ? { state: patch.state as NonNullable<Json> } : {}),
        })
        .eq("id", id)
        .eq("user_id", this.userId)
        .select("id"),
    );
    if (rows.length === 0) throw new Error("This saved view no longer exists.");
  }

  async deleteSavedView(id: string) {
    const rows = check(
      await this.db
        .from("saved_views")
        .delete()
        .eq("id", id)
        .eq("user_id", this.userId)
        .select("id"),
    );
    if (rows.length === 0) throw new Error("This saved view no longer exists.");
  }

  async listReports(q: ReportQuery = {}) {
    const { from, to } = rangeOf(q);
    const sort = q.sort ?? { field: "generatedAt", direction: "desc" };
    const page = pageOf(
      await this.db
        .from("reports")
        .select((sort.field === "client" ? "*, clients(name)" : "*") as "*", { count: "exact" })
        .eq("organization_id", this.orgId)
        .order(REPORT_SORT_COLUMNS[sort.field], { ascending: sort.direction === "asc" })
        .order("generated_at", { ascending: false })
        .order("id")
        .range(from, to),
      (r) => r,
    );
    const labels = await this.actorLabels(page.rows.map((r) => r.generated_by));
    return {
      rows: page.rows.map((r) => m.toReport(r, labels.get(r.generated_by) ?? null)),
      total: page.total,
    };
  }

  async recordReport(entry: Parameters<EstateRepository["recordReport"]>[0]) {
    const row = {
      organization_id: this.orgId,
      scope: {
        ...(entry.scope?.subscriptionId ? { subscriptionId: entry.scope.subscriptionId } : {}),
        ...(entry.scope?.projectId ? { projectId: entry.scope.projectId } : {}),
        ...(entry.scope?.environmentId ? { environmentId: entry.scope.environmentId } : {}),
        ...(entry.scope?.connectionId ? { connectionId: entry.scope.connectionId } : {}),
      },
      report_type: entry.reportType,
      date_from: entry.dateFrom,
      date_to: entry.dateTo,
      format: entry.format,
      generated_by: this.userId,
    };
    // MT-F3: an "All clients" report of a client-restricted member covers only the clients
    // they may access. It is recorded once per such client, which the existing policy allows
    // (an organization-wide record stays reserved to members with all-clients access). One
    // statement: every record is written, or none and the request is not carried out.
    let clientIds: (string | null)[] = [entry.clientId];
    if (entry.clientId === null) {
      const member = check(
        await this.db
          .from("organization_members")
          .select("client_access")
          .eq("organization_id", this.orgId)
          .eq("user_id", this.userId)
          .single(),
      );
      if (member.client_access === "restricted") {
        // A report on one directory is about that directory's client alone.
        const one = entry.scope?.connectionId;
        // Every client, also beyond the first 1,000: a cut list would record a report that
        // covers more clients than its records say (C-18).
        clientIds = one
          ? check(
              await this.db
                .from("cloud_connections")
                .select("client_id")
                .eq("organization_id", this.orgId)
                .eq("id", one),
            ).map((c) => c.client_id)
          : (
              await readSteady(
                "Clients of the report",
                (from, to) =>
                  this.db
                    .from("clients")
                    .select("id")
                    .eq("organization_id", this.orgId)
                    .order("id")
                    .range(from, to),
                fail,
              )
            ).map((c) => c.id);
        if (clientIds.length === 0) throw new Error("No client to report on");
      }
    }
    check(
      await this.db.from("reports").insert(clientIds.map((client_id) => ({ ...row, client_id }))),
    );
  }

  // ------------------------------------------------------------------ organization
  async listMembers(): Promise<Member[]> {
    const members = await readSteady(
      "Members",
      (from, to) =>
        this.db
          .from("organization_members")
          .select("*")
          .eq("organization_id", this.orgId)
          .order("user_id")
          .range(from, to),
      fail,
    );
    // One row for each member and client: a cut list would show, and save, too few clients.
    const clientRows = await readSteady(
      "Clients of members",
      (from, to) =>
        this.db
          .from("client_members")
          .select("user_id, client_id")
          .eq("organization_id", this.orgId)
          .order("user_id")
          .order("client_id")
          .range(from, to),
      fail,
    );
    const profiles = await this.profiles(members.map((x) => x.user_id));
    const byId = new Map(profiles.map((p) => [p.id, p]));
    return members.map((x) => ({
      userId: x.user_id,
      email: byId.get(x.user_id)?.email ?? "",
      fullName: byId.get(x.user_id)?.full_name ?? null,
      role: x.role as Role,
      clientAccess: x.client_access as Member["clientAccess"],
      clientIds: clientRows.filter((c) => c.user_id === x.user_id).map((c) => c.client_id),
      createdAt: x.created_at,
    }));
  }

  async updateOrganization(patch: OrganizationPatch): Promise<void> {
    checkAffected(
      await this.db
        .from("organizations")
        .update({
          name: patch.name,
          type: patch.type,
          default_currency: patch.defaultCurrency,
          timezone: patch.timezone,
          settings: patch.settings as unknown as NonNullable<Json> | undefined,
        })
        .eq("id", this.orgId)
        .select("id"),
      "The organization",
    );
  }

  async updateMember(userId: string, patch: MemberPatch): Promise<void> {
    if (patch.role !== undefined || patch.clientAccess !== undefined) {
      checkAffected(
        await this.db
          .from("organization_members")
          .update({ role: patch.role, client_access: patch.clientAccess })
          .eq("organization_id", this.orgId)
          .eq("user_id", userId)
          .select("user_id"),
        "The member",
      );
    }
    if (patch.clientIds) {
      const wanted: string[] = [...new Set(patch.clientIds)];
      if (wanted.some((id) => !UUID_RE.test(id))) throw new RepositoryError("Invalid client id");
      // Remove clients no longer granted, then add new ones. Composite foreign keys reject
      // clients that belong to another organization. An address holds about 200 ids, so what goes
      // is looked up first instead of naming everything that stays.
      const assigned = await readSteady(
        "Clients of the member",
        (from, to) =>
          this.db
            .from("client_members")
            .select("client_id")
            .eq("organization_id", this.orgId)
            .eq("user_id", userId)
            .order("client_id")
            .range(from, to),
        fail,
      );
      const keep = new Set(wanted);
      const gone = assigned.map((a) => a.client_id).filter((id) => !keep.has(id));
      for (const part of lookupParts(gone, 100))
        check(
          await this.db
            .from("client_members")
            .delete()
            .eq("organization_id", this.orgId)
            .eq("user_id", userId)
            .in("client_id", part),
        );
      if (wanted.length) {
        check(
          await this.db.from("client_members").upsert(
            wanted.map((client_id) => ({
              organization_id: this.orgId,
              client_id,
              user_id: userId,
            })),
            { onConflict: "client_id,user_id", ignoreDuplicates: true },
          ),
        );
      }
    }
  }

  async removeMember(userId: string): Promise<void> {
    checkAffected(
      await this.db
        .from("organization_members")
        .delete()
        .eq("organization_id", this.orgId)
        .eq("user_id", userId)
        .select("user_id"),
      "The membership",
    );
  }

  async createInvitation(input: InvitationInput) {
    const res = await fetch("/api/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: this.orgId, ...input }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      inviteUrl?: string;
      emailSent?: boolean;
      error?: string;
      code?: string;
    };
    if (!res.ok || !body.inviteUrl)
      throw new RepositoryError(body.error ?? "The invitation could not be created", body.code);
    return { inviteUrl: body.inviteUrl, emailSent: !!body.emailSent };
  }

  async revokeInvitation(id: string): Promise<void> {
    checkAffected(
      await this.db
        .from("organization_invitations")
        .update({ revoked_at: new Date().toISOString() })
        .eq("organization_id", this.orgId)
        .eq("id", id)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .select("id"),
      "The invitation",
    );
  }

  async updateProfile(patch: { fullName: string | null }): Promise<void> {
    const { data } = await this.db.auth.getUser();
    if (!data.user) throw new RepositoryError("Not signed in");
    checkAffected(
      await this.db
        .from("profiles")
        .update({ full_name: patch.fullName })
        .eq("id", data.user.id)
        .select("id"),
      "Your profile",
    );
  }

  async listInvitations() {
    const rows = await readSteady(
      "Invitations",
      (from, to) =>
        this.db
          .from("organization_invitations")
          // token_hash is deliberately not readable by clients (column-level grant)
          .select("id, email, role, client_access, expires_at, accepted_at, revoked_at, created_at")
          .eq("organization_id", this.orgId)
          .order("created_at", { ascending: false })
          .order("id")
          .range(from, to),
      fail,
    );
    return rows.map(m.toInvitation);
  }
}
