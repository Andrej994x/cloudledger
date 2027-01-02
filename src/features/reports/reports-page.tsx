"use client";

import type { ReportSortField } from "@/lib/data/repository";
import { ArrowLeft, Download, FileBarChart, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { downloadText } from "@/components/shared/filters";
import { FormField } from "@/components/shared/form-field";
import { Logo } from "@/components/shared/logo";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, LoadingBlock, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DataTable, useServerSorting } from "@/components/shared/data-table";
import {
  useClients,
  useDirectoryTitle,
  useEnvironments,
  useGraphConnections,
  usePagedQuery,
  useProjects,
  useRepoQuery,
  useSubscriptions,
  useWorkspaceKey,
  useClientName,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import {
  useAllClientsAccess,
  useCan,
  useHref,
  useRepository,
  useWorkspace,
} from "@/lib/data/workspace-context";
import { DETAILED_PAGE_SIZE } from "@/lib/use-page";
import { csvFilename, toCsv } from "@/lib/domain/csv";
import { RANGE_PRESET_LABELS, rangeFromPreset, type RangePreset } from "@/lib/domain/dates";
import { directoryTitle } from "@/lib/domain/connection-name";
import { formatDate } from "@/lib/domain/format";
import type { ReportLogEntry, ReportType } from "@/lib/domain/types";
import { ReportBody } from "./report-view";
import {
  REPORT_REQUEST_LABELS,
  REPORT_TYPES,
  reportParamsSchema,
  reportScopeKey,
  reportRange,
  reportPeriod,
  reportExportSuffix,
  reportQueryString,
  type ReportParams,
} from "./report-types";

const ALL = "__all__";

type ReportFormat = "html" | "csv" | "pdf";

/**
 * Records an explicit report request in the report history and, through its trigger, the audit
 * log (F-403, OD-30-5): "Open report" on the Reports page (html), "Download CSV" (csv) and
 * "Print or save as PDF" (pdf). Recording is a precondition, not best effort: the request is
 * carried out only after `record` resolved. Viewing a report link, refreshing it, following it
 * from the history or prefetching it records nothing: the preview is read-only.
 */
function useReportRecorder() {
  const repo = useRepository();
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  return useCallback(
    async (p: ReportParams, format: ReportFormat) => {
      const dates = reportRange(p.type, p);
      await repo.recordReport({
        clientId: p.client,
        scope: {
          subscriptionId: p.subscription,
          projectId: p.project,
          environmentId: p.environment,
          connectionId: p.directory,
        },
        reportType: p.type,
        dateFrom: dates.from,
        dateTo: dates.to,
        format,
      });
      await qc.invalidateQueries({ queryKey: [...ns, "reports"] });
    },
    [repo, qc, ns],
  );
}

/**
 * Resolves a report's client, subscription, project and environment against the user's own
 * data (F-404, MT-F4): an id of another client or organization, one the user cannot access,
 * or one that does not exist makes the link invalid, the same way in every case, instead of
 * producing an unscoped, mislabelled or empty report.
 */
function useReportScope(p: ReportParams | null) {
  const refined = !!(p && (p.subscription || p.project || p.environment || p.directory));
  const checked = !!(p && (p.client || refined));
  const q = useRepoQuery(reportScopeKey(p), async (r) => {
    if (!p || !checked)
      return { clients: [], subscriptions: [], projects: [], environments: [], directories: [] };
    const [clients, subscriptions, projects, environments, directories] = await Promise.all([
      p.client ? r.listClients({ includeArchived: true }) : Promise.resolve([]),
      p.subscription && p.client ? r.listSubscriptions(p.client) : Promise.resolve([]),
      p.project && p.client ? r.listProjects(p.client) : Promise.resolve([]),
      p.environment ? r.listEnvironments() : Promise.resolve([]),
      p.directory ? r.listGraphConnections(p.client) : Promise.resolve([]),
    ]);
    return { clients, subscriptions, projects, environments, directories };
  });
  if (!p) return { status: "invalid" as const, labels: [] };
  if (!checked) return { status: "valid" as const, labels: [] };
  if (q.error) return { status: "error" as const, labels: [], retry: () => void q.refetch() };
  if (!q.data) return { status: "pending" as const, labels: [] };
  if (p.client && !q.data.clients.some((c) => c.id === p.client))
    return { status: "invalid" as const, labels: [] };
  const sub = p.subscription
    ? q.data.subscriptions.find((s) => s.id === p.subscription && s.clientId === p.client)
    : null;
  const project = p.project
    ? q.data.projects.find((x) => x.id === p.project && x.clientId === p.client)
    : null;
  const env = p.environment ? q.data.environments.find((e) => e.id === p.environment) : null;
  const directory = p.directory ? q.data.directories.find((d) => d.id === p.directory) : null;
  if (
    (p.subscription && !sub) ||
    (p.project && !project) ||
    (p.environment && !env) ||
    (p.directory && !directory)
  )
    return { status: "invalid" as const, labels: [] };
  return {
    status: "valid" as const,
    labels: [
      sub ? `Subscription: ${sub.displayName}` : null,
      project ? `Project: ${project.name}` : null,
      env ? `Environment: ${env.name}` : null,
      directory ? `Directory: ${directoryTitle(directory, q.data.directories)}` : null,
    ].filter((x): x is string => !!x),
  };
}

const NOT_RECORDED =
  "CloudLedger records every report request in the audit log. Recording this one failed, so it was not carried out. Check your connection and permissions, then try again.";

/** A member with access to some clients gets a report on those; it does not claim to cover all. */
function useAllClientsLabel(): string {
  return useAllClientsAccess() ? "All clients" : "All clients you have access to";
}

/** Every directory or one of them, in place of filters that cannot narrow a directory (H-09). */
function DirectoryScope({
  clientId,
  value,
  onChange,
}: {
  clientId: string | null;
  value: string;
  onChange: (id: string) => void;
}) {
  const { data, error } = useGraphConnections(clientId);
  const title = useDirectoryTitle();
  const clientName = useClientName();
  return (
    <div className="grid gap-1.5" data-testid="report-directories">
      {error ? (
        <p className="text-sm text-muted-foreground">
          The connected directories could not be loaded.
        </p>
      ) : data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {clientId ? "No directory is connected for this client." : "No directory is connected."}
        </p>
      ) : (
        <FormField label="Directory" htmlFor="rep-directory">
          <Select value={value} onValueChange={onChange} disabled={!data}>
            <SelectTrigger id="rep-directory" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                {data ? `All directories (${data.length})` : "All directories"}
              </SelectItem>
              {data?.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {title(c)}
                  {!clientId && ` (${clientName(c.clientId)})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      )}
      <p className="text-xs text-muted-foreground">
        A subscription, project or environment cannot narrow a directory.
      </p>
    </div>
  );
}

export function ReportsPage() {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const scope = useScope();
  const scopeClient = scope.clientId;
  const { data: clients = [] } = useClients();
  const clientName = useClientName();
  const [type, setType] = useState<ReportType>("executive");
  const [client, setClientState] = useState<string>(scopeClient ?? ALL);
  // Subscription, project and environment start from the top-bar scope (F-404, G-01).
  const [subscription, setSubscription] = useState<string>(scope.subscriptionId ?? ALL);
  const [project, setProject] = useState<string>(scope.projectId ?? ALL);
  const [environment, setEnvironment] = useState<string>(scope.environmentId ?? ALL);
  // The stored top-bar scope is read after mount; follow it until the user edits the form.
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (edited) return;
    /* eslint-disable react-hooks/set-state-in-effect -- adopt the hydrated top-bar scope */
    setClientState(scope.clientId ?? ALL);
    setSubscription(scope.subscriptionId ?? ALL);
    setProject(scope.projectId ?? ALL);
    setEnvironment(scope.environmentId ?? ALL);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [edited, scope.clientId, scope.subscriptionId, scope.projectId, scope.environmentId]);
  const [directoryId, setDirectoryId] = useState<string>(ALL);
  const setClient = (id: string) => {
    setEdited(true);
    setClientState(id);
    // Subscriptions and projects belong to one client.
    setSubscription(ALL);
    setProject(ALL);
    setDirectoryId(ALL);
  };
  const reportClient = client === ALL ? null : client;
  const directory = REPORT_TYPES[type].scope === "directory";
  const allClients = useAllClientsLabel();
  const { data: subscriptions = [] } = useSubscriptions(reportClient ?? undefined);
  const { data: projects = [] } = useProjects(reportClient ?? undefined);
  const { data: environments = [] } = useEnvironments();
  const envName = new Map(environments.map((e) => [e.id, e.name]));
  const directoryName = useDirectoryTitle();
  const [preset, setPreset] = useState<RangePreset | "custom">("last_month");
  const [custom, setCustom] = useState(() => rangeFromPreset("30d"));
  const [error, setError] = useState<string | null>(null);
  const { sort, serverSorting } = useServerSorting<ReportSortField>({
    field: "generatedAt",
    desc: true,
  });
  const history = usePagedQuery(["reports", sort], (r, at) => r.listReports({ sort, ...at }), {
    pageSize: DETAILED_PAGE_SIZE,
  });
  const record = useReportRecorder();
  const [opening, setOpening] = useState(false);
  const available = (Object.keys(REPORT_TYPES) as ReportType[]).filter((t) =>
    can(REPORT_TYPES[t].permission),
  );

  const open = () => {
    const range = preset === "custom" ? custom : rangeFromPreset(preset);
    const parsed = reportParamsSchema.safeParse({
      type,
      client: reportClient,
      subscription: !directory && reportClient && subscription !== ALL ? subscription : null,
      project: !directory && reportClient && project !== ALL ? project : null,
      environment: !directory && environment !== ALL ? environment : null,
      directory: directory && directoryId !== ALL ? directoryId : null,
      ...reportRange(type, range),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid report settings");
      return;
    }
    setError(null);
    // The explicit request is recorded before the report opens (F-403, OD-30-5); a second
    // click while it is recorded is ignored, so one request is one record.
    if (opening) return;
    setOpening(true);
    record(parsed.data, "html").then(
      () => router.push(href(`/reports/view?${reportQueryString(parsed.data)}`)),
      () => {
        setOpening(false);
        setError(NOT_RECORDED);
      },
    );
  };

  return (
    <>
      <PageHeader
        scoped={false}
        title="Reports"
        description="Open a report to print it, save it as PDF or download its rows as CSV."
      />
      {!can("reports.generate") ? (
        <EmptyState
          icon={FileBarChart}
          title="Your role cannot generate reports"
          description="Ask an owner or administrator for a role with report access."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="grid content-start gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {available.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setType(t)}
                aria-pressed={type === t}
                className="flex flex-col rounded-xl border bg-card px-4 py-3 text-left transition-colors outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/5"
              >
                <p className="font-medium">{REPORT_TYPES[t].label}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {REPORT_TYPES[t].description}
                </p>
              </button>
            ))}
          </div>
          <Card className="h-fit">
            <CardHeader>
              <CardTitle>{REPORT_TYPES[type].label}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              <FormField label="Client" htmlFor="rep-client">
                <Select value={client} onValueChange={setClient}>
                  <SelectTrigger id="rep-client" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{allClients}</SelectItem>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              {directory ? (
                <DirectoryScope
                  clientId={reportClient}
                  value={directoryId}
                  onChange={setDirectoryId}
                />
              ) : (
                <>
                  <FormField label="Subscription" htmlFor="rep-subscription">
                    <Select
                      value={reportClient ? subscription : ALL}
                      onValueChange={(v) => {
                        setEdited(true);
                        setSubscription(v);
                      }}
                      disabled={!reportClient}
                    >
                      <SelectTrigger id="rep-subscription" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ALL}>
                          {reportClient ? "All subscriptions" : "Select a client first"}
                        </SelectItem>
                        {subscriptions.map((x) => (
                          <SelectItem key={x.id} value={x.id}>
                            {x.displayName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                  <FormField label="Project" htmlFor="rep-project">
                    <Select
                      value={reportClient ? project : ALL}
                      onValueChange={(v) => {
                        setEdited(true);
                        setProject(v);
                      }}
                      disabled={!reportClient}
                    >
                      <SelectTrigger id="rep-project" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ALL}>
                          {reportClient ? "All projects" : "Select a client first"}
                        </SelectItem>
                        {projects.map((x) => (
                          <SelectItem key={x.id} value={x.id}>
                            {x.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                  <FormField label="Environment" htmlFor="rep-environment">
                    <Select
                      value={environment}
                      onValueChange={(v) => {
                        setEdited(true);
                        setEnvironment(v);
                      }}
                    >
                      <SelectTrigger id="rep-environment" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ALL}>All environments</SelectItem>
                        {environments.map((x) => (
                          <SelectItem key={x.id} value={x.id}>
                            {x.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                </>
              )}
              {REPORT_TYPES[type].usesPeriod ? (
                <FormField label="Period" htmlFor="rep-period">
                  <Select
                    value={preset}
                    onValueChange={(v) => setPreset(v as RangePreset | "custom")}
                  >
                    <SelectTrigger id="rep-period" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(RANGE_PRESET_LABELS) as RangePreset[]).map((p) => (
                        <SelectItem key={p} value={p}>
                          {RANGE_PRESET_LABELS[p]}
                        </SelectItem>
                      ))}
                      <SelectItem value="custom">Custom range</SelectItem>
                    </SelectContent>
                  </Select>
                </FormField>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Shows the current state, as of the latest sync.
                </p>
              )}
              {REPORT_TYPES[type].usesPeriod && preset === "custom" && (
                <div className="grid gap-3 min-[26rem]:grid-cols-2">
                  <FormField label="From" htmlFor="rep-from">
                    <Input
                      id="rep-from"
                      type="date"
                      value={custom.from}
                      onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                    />
                  </FormField>
                  <FormField label="To" htmlFor="rep-to">
                    <Input
                      id="rep-to"
                      type="date"
                      value={custom.to}
                      onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                    />
                  </FormField>
                </div>
              )}
              {error && (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              )}
              <Button onClick={open} disabled={opening}>
                <FileBarChart aria-hidden /> {opening ? "Opening…" : "Open report"}
              </Button>
            </CardContent>
          </Card>
        </div>
      )}
      <Card className="mt-4">
        <CardHeader>
          <div>
            <CardTitle>Report requests</CardTitle>
            <CardDescription>
              Opening, downloading and printing a report is recorded here and in the audit log.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {history.error ? (
            <ErrorState error={history.error} onRetry={() => void history.refetch()} />
          ) : (
            <DataTable<ReportLogEntry>
              data={history.rows}
              isLoading={history.isLoading}
              busy={history.busy}
              pagination={history.pagination}
              serverSorting={serverSorting}
              caption="Report requests"
              getRowId={(r) => r.id}
              dense
              empty="No report requests yet."
              rowHref={(r) =>
                href(
                  `/reports/view?${reportQueryString({
                    type: r.reportType,
                    client: r.clientId,
                    subscription: r.subscriptionId,
                    project: r.projectId,
                    environment: r.environmentId,
                    directory: r.connectionId,
                    ...reportRange(r.reportType, { from: r.dateFrom, to: r.dateTo }),
                  })}`,
                )
              }
              columns={[
                {
                  accessorKey: "generatedAt",
                  header: "Requested",
                  cell: ({ getValue }) => formatDate(getValue() as string, { time: true }),
                },
                {
                  accessorKey: "reportType",
                  header: "Report",
                  cell: ({ getValue }) => REPORT_TYPES[getValue() as ReportType].label,
                },
                {
                  id: "client",
                  header: "Client",
                  accessorFn: (r) => (r.clientId ? clientName(r.clientId) : "All clients"),
                },
                {
                  id: "scope",
                  header: "Scope",
                  enableSorting: false,
                  accessorFn: (r) =>
                    [
                      r.subscriptionId ? "Subscription" : null,
                      r.projectId ? "Project" : null,
                      r.environmentId ? (envName.get(r.environmentId) ?? "Environment") : null,
                      r.connectionId ? directoryName(r.connectionId) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—",
                },
                {
                  id: "period",
                  header: "Period",
                  accessorFn: (r) => reportPeriod(r.reportType, r.dateFrom, r.dateTo),
                },
                {
                  accessorKey: "format",
                  header: "Request",
                  cell: ({ getValue }) => REPORT_REQUEST_LABELS[getValue() as ReportFormat],
                },
              ]}
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}

export function ReportViewPage() {
  const params = useSearchParams();
  const href = useHref();
  const { organization, mode } = useWorkspace();
  const nameOf = useClientName();
  const allClients = useAllClientsLabel();
  const parsed = reportParamsSchema.safeParse({
    type: params.get("type"),
    client: params.get("client"),
    subscription: params.get("subscription"),
    project: params.get("project"),
    environment: params.get("environment"),
    directory: params.get("directory"),
    from: params.get("from"),
    to: params.get("to"),
  });
  const record = useReportRecorder();
  const scope = useReportScope(parsed.success ? parsed.data : null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<ReportFormat | null>(null);
  const [generatedAt] = useState(() => new Date().toISOString());

  /** Records the export first; only a recorded export is downloaded or printed (F-403). */
  const exportAs = async (p: ReportParams, format: "csv" | "pdf", run: () => void) => {
    setExportError(null);
    setExporting(format);
    try {
      await record(p, format);
    } catch {
      setExportError(NOT_RECORDED);
      return;
    } finally {
      setExporting(null);
    }
    run();
  };

  if (!parsed.success || scope.status === "invalid")
    return (
      <EmptyState
        icon={FileBarChart}
        title="This report link is not valid"
        description="Its type, scope or dates could not be read, or you have no access to that scope. Open the report again from the Reports page."
        action={
          <Button size="sm" asChild>
            <Link href={href("/reports")}>Back to reports</Link>
          </Button>
        }
      />
    );
  const p = parsed.data;
  if (scope.status === "error")
    return (
      <EmptyState
        icon={FileBarChart}
        title="The report scope could not be checked"
        description="Check your connection and try again."
        action={
          <Button size="sm" onClick={scope.retry}>
            Try again
          </Button>
        }
      />
    );
  if (scope.status === "pending")
    return (
      <div className="mx-auto max-w-5xl" role="status" aria-label="Checking the report scope">
        <LoadingBlock rows={6} />
      </div>
    );
  const meta = REPORT_TYPES[p.type];
  const clientName = p.client ? nameOf(p.client) : allClients;
  const whole =
    meta.scope === "directory" && !p.directory ? ["All connected Microsoft Entra directories"] : [];
  const narrowed =
    meta.scope === "directory" &&
    ["subscription", "project", "environment"].some((k) => !!params.get(k));

  return (
    <article className="print-page mx-auto max-w-5xl">
      <ReportBody
        key={p.type}
        params={p}
        toolbar={(csv, ready) => (
          <>
            <div className="no-print mb-6 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" asChild>
                <Link href={href("/reports")}>
                  <ArrowLeft aria-hidden /> Reports
                </Link>
              </Button>
              <div className="ml-auto flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!csv || exporting !== null}
                  onClick={() => {
                    if (!csv) return;
                    void exportAs(p, "csv", () =>
                      downloadText(
                        csvFilename(
                          `${csv.name}${csv.partial ? "-partial" : ""}-${reportExportSuffix(p)}`,
                        ),
                        toCsv(csv.rows, csv.columns),
                      ),
                    );
                  }}
                >
                  <Download aria-hidden /> Download CSV
                </Button>
                <Button
                  size="sm"
                  disabled={!ready || exporting !== null}
                  onClick={() => void exportAs(p, "pdf", () => window.print())}
                >
                  <Printer aria-hidden /> Print or save as PDF
                </Button>
              </div>
            </div>
            {exportError && (
              <p
                role="alert"
                className="no-print mb-4 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"
              >
                {exportError}
              </p>
            )}
            <header className="mb-6 flex flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
              <div className="min-w-0 wrap-anywhere">
                <Logo />
                <h1 className="mt-4 text-2xl font-semibold tracking-tight">{meta.label}</h1>
                <p className="text-sm text-muted-foreground" data-testid="report-scope">
                  {[clientName, ...scope.labels, ...whole, organization.name].join(" · ")}
                </p>
                {narrowed && (
                  <p className="text-xs text-muted-foreground">
                    The link names a subscription, project or environment. That cannot narrow a
                    directory, so the report covers all of it.
                  </p>
                )}
              </div>
              <div className="shrink-0 text-xs text-muted-foreground sm:text-right">
                <dl>
                  <div>
                    <dt className="inline">Period: </dt>
                    <dd className="inline">
                      {meta.usesPeriod
                        ? `${formatDate(p.from)} – ${formatDate(p.to)}`
                        : "Current state"}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline">Generated: </dt>
                    <dd className="inline">{formatDate(generatedAt, { time: true })}</dd>
                  </div>
                </dl>
                {mode === "demo" && (
                  <p className="mt-1 font-medium text-warning">Synthetic demo data</p>
                )}
              </div>
            </header>
          </>
        )}
      />
      <footer className="mt-10 border-t pt-3 text-xs text-muted-foreground">
        Generated by CloudLedger from read-only provider data. Missing data is shown as unavailable,
        never as zero. Amounts in different currencies are never combined.
      </footer>
    </article>
  );
}
