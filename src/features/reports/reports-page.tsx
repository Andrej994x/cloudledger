"use client";

import { ArrowLeft, Download, FileBarChart, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { downloadText } from "@/components/shared/filters";
import { FormField } from "@/components/shared/form-field";
import { Logo } from "@/components/shared/logo";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, LoadingBlock } from "@/components/shared/states";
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
import { DataTable } from "@/components/shared/data-table";
import {
  useClientMap,
  useClients,
  useEnvironments,
  useProjects,
  useRepoQuery,
  useSubscriptions,
  useWorkspaceKey,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref, useRepository, useWorkspace } from "@/lib/data/workspace-context";
import { csvFilename, toCsv } from "@/lib/domain/csv";
import { RANGE_PRESET_LABELS, rangeFromPreset, type RangePreset } from "@/lib/domain/dates";
import { formatDate } from "@/lib/domain/format";
import type { ReportLogEntry, ReportType } from "@/lib/domain/types";
import { ReportBody } from "./report-view";
import {
  REPORT_TYPES,
  reportParamsSchema,
  reportQueryString,
  type ReportParams,
} from "./report-types";

const ALL = "__all__";

type ReportFormat = "html" | "csv" | "pdf";

/**
 * Records a report generation in the report history and, through its trigger, the audit log
 * (F-403). Recording is a precondition, not best effort: callers only show, download or print
 * a report after `record` resolved.
 */
function useReportRecorder() {
  const repo = useRepository();
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  return useCallback(
    async (p: ReportParams, format: ReportFormat) => {
      await repo.recordReport({
        clientId: p.client,
        scope: {
          subscriptionId: p.subscription,
          projectId: p.project,
          environmentId: p.environment,
        },
        reportType: p.type,
        dateFrom: p.from,
        dateTo: p.to,
        format,
      });
      await qc.invalidateQueries({ queryKey: [...ns, "reports"] });
    },
    [repo, qc, ns],
  );
}

/**
 * Records the HTML view of a report once per opened link (also for direct and history links)
 * and reports whether the report may be shown.
 */
function useRecordedView(p: ReportParams | null) {
  // Recorded only once the scope is known to be valid (the caller passes null until then).
  const record = useReportRecorder();
  const key = p ? reportQueryString(p) : null;
  const [result, setResult] = useState<{ key: string; ok: boolean } | null>(null);
  const [attemptNo, setAttemptNo] = useState(0);
  const started = useRef<string | null>(null);
  const type = p?.type;
  const client = p?.client ?? null;
  const subscription = p?.subscription ?? null;
  const project = p?.project ?? null;
  const environment = p?.environment ?? null;
  const from = p?.from;
  const to = p?.to;
  useEffect(() => {
    if (!key || !type || !from || !to) return;
    const attemptKey = `${key}#${attemptNo}`;
    if (started.current === attemptKey) return; // Strict Mode re-runs effects once.
    started.current = attemptKey;
    record({ type, client, subscription, project, environment, from, to }, "html").then(
      () => setResult({ key: attemptKey, ok: true }),
      () => setResult({ key: attemptKey, ok: false }),
    );
  }, [key, attemptNo, record, type, client, subscription, project, environment, from, to]);
  const current = key ? `${key}#${attemptNo}` : null;
  const status: "pending" | "recorded" | "failed" =
    !result || result.key !== current ? "pending" : result.ok ? "recorded" : "failed";
  return { status, retry: () => setAttemptNo((n) => n + 1) };
}

/**
 * Resolves a report's subscription, project and environment against the user's own data
 * (F-404): an id of another client, or one the user cannot access, makes the link invalid
 * instead of producing an unscoped or mislabelled report.
 */
function useReportScope(p: ReportParams | null) {
  const refined = !!(p && (p.subscription || p.project || p.environment));
  const q = useRepoQuery(["report-scope", p?.client ?? null, refined], async (r) => {
    if (!p || !refined) return { subscriptions: [], projects: [], environments: [] };
    const [subscriptions, projects, environments] = await Promise.all([
      p.subscription && p.client ? r.listSubscriptions(p.client) : Promise.resolve([]),
      p.project && p.client ? r.listProjects(p.client) : Promise.resolve([]),
      p.environment ? r.listEnvironments() : Promise.resolve([]),
    ]);
    return { subscriptions, projects, environments };
  });
  if (!p) return { status: "invalid" as const, labels: [] };
  if (!refined) return { status: "valid" as const, labels: [] };
  if (q.error) return { status: "error" as const, labels: [], retry: () => void q.refetch() };
  if (!q.data) return { status: "pending" as const, labels: [] };
  const sub = p.subscription
    ? q.data.subscriptions.find((s) => s.id === p.subscription && s.clientId === p.client)
    : null;
  const project = p.project
    ? q.data.projects.find((x) => x.id === p.project && x.clientId === p.client)
    : null;
  const env = p.environment ? q.data.environments.find((e) => e.id === p.environment) : null;
  if ((p.subscription && !sub) || (p.project && !project) || (p.environment && !env))
    return { status: "invalid" as const, labels: [] };
  return {
    status: "valid" as const,
    labels: [
      sub ? `Subscription: ${sub.displayName}` : null,
      project ? `Project: ${project.name}` : null,
      env ? `Environment: ${env.name}` : null,
    ].filter((x): x is string => !!x),
  };
}

const NOT_RECORDED =
  "CloudLedger records every generated report in the audit log. Recording this one failed, so it was not created. Check your connection and permissions, then try again.";

export function ReportsPage() {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const scope = useScope();
  const scopeClient = scope.clientId;
  const { data: clients = [] } = useClients();
  const clientMap = useClientMap();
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
  const setClient = (id: string) => {
    setEdited(true);
    setClientState(id);
    // Subscriptions and projects belong to one client.
    setSubscription(ALL);
    setProject(ALL);
  };
  const reportClient = client === ALL ? null : client;
  const { data: subscriptions = [] } = useSubscriptions(reportClient ?? undefined);
  const { data: projects = [] } = useProjects(reportClient ?? undefined);
  const { data: environments = [] } = useEnvironments();
  const envName = new Map(environments.map((e) => [e.id, e.name]));
  const [preset, setPreset] = useState<RangePreset | "custom">("last_month");
  const [custom, setCustom] = useState(() => rangeFromPreset("30d"));
  const [error, setError] = useState<string | null>(null);
  const history = useRepoQuery(["reports"], (r) => r.listReports());
  const available = (Object.keys(REPORT_TYPES) as ReportType[]).filter((t) =>
    can(REPORT_TYPES[t].permission),
  );

  const open = () => {
    const range = preset === "custom" ? custom : rangeFromPreset(preset);
    const parsed = reportParamsSchema.safeParse({
      type,
      client: reportClient,
      subscription: reportClient && subscription !== ALL ? subscription : null,
      project: reportClient && project !== ALL ? project : null,
      environment: environment !== ALL ? environment : null,
      ...range,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid report settings");
      return;
    }
    setError(null);
    // The report view records the generation before showing anything (F-403).
    router.push(href(`/reports/view?${reportQueryString(parsed.data)}`));
  };

  return (
    <>
      <PageHeader
        scoped={false}
        title="Reports"
        description="Client-ready reports built from the same data you see in CloudLedger. Print or save as PDF from the report view, or download the underlying rows as CSV."
      />
      {!can("reports.generate") ? (
        <EmptyState
          icon={FileBarChart}
          title="Your role cannot generate reports"
          description="Ask an owner or administrator for a role with report access."
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
          <div className="grid gap-3 sm:grid-cols-2">
            {available.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setType(t)}
                aria-pressed={type === t}
                className="rounded-xl border bg-card p-4 text-left transition-colors outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/5"
              >
                <p className="font-medium">{REPORT_TYPES[t].label}</p>
                <p className="mt-1 text-sm text-muted-foreground">{REPORT_TYPES[t].description}</p>
              </button>
            ))}
          </div>
          <Card className="h-fit">
            <CardHeader>
              <div>
                <CardTitle>{REPORT_TYPES[type].label}</CardTitle>
                <CardDescription>Choose the scope and period</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="grid gap-4">
              <FormField label="Client" htmlFor="rep-client">
                <Select value={client} onValueChange={setClient}>
                  <SelectTrigger id="rep-client" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All clients</SelectItem>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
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
                  This report shows the current state, as of the latest sync.
                </p>
              )}
              {REPORT_TYPES[type].usesPeriod && preset === "custom" && (
                <div className="grid grid-cols-2 gap-3">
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
              <Button onClick={open}>
                <FileBarChart aria-hidden /> Open report
              </Button>
            </CardContent>
          </Card>
        </div>
      )}
      <Card className="mt-6">
        <CardHeader>
          <div>
            <CardTitle>Recently generated</CardTitle>
            <CardDescription>
              Every generated report is also recorded in the audit log.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <DataTable<ReportLogEntry>
            data={history.data ?? []}
            isLoading={history.isLoading}
            getRowId={(r) => r.id}
            dense
            pageSize={10}
            empty="No reports generated yet."
            rowHref={(r) =>
              href(
                `/reports/view?${reportQueryString({
                  type: r.reportType,
                  client: r.clientId,
                  subscription: r.subscriptionId,
                  project: r.projectId,
                  environment: r.environmentId,
                  from: r.dateFrom,
                  to: r.dateTo,
                })}`,
              )
            }
            columns={[
              {
                accessorKey: "generatedAt",
                header: "Generated",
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
                accessorFn: (r) =>
                  r.clientId ? (clientMap.get(r.clientId)?.name ?? "—") : "All clients",
              },
              {
                id: "scope",
                header: "Scope",
                accessorFn: (r) =>
                  [
                    r.subscriptionId ? "Subscription" : null,
                    r.projectId ? "Project" : null,
                    r.environmentId ? (envName.get(r.environmentId) ?? "Environment") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—",
              },
              {
                id: "period",
                header: "Period",
                accessorFn: (r) => `${r.dateFrom} – ${r.dateTo}`,
              },
              {
                accessorKey: "format",
                header: "Format",
                cell: ({ getValue }) => String(getValue()).toUpperCase(),
              },
            ]}
          />
        </CardContent>
      </Card>
    </>
  );
}

export function ReportViewPage() {
  const params = useSearchParams();
  const href = useHref();
  const { organization, mode } = useWorkspace();
  const clients = useClientMap();
  const parsed = reportParamsSchema.safeParse({
    type: params.get("type"),
    client: params.get("client"),
    subscription: params.get("subscription"),
    project: params.get("project"),
    environment: params.get("environment"),
    from: params.get("from"),
    to: params.get("to"),
  });
  const record = useReportRecorder();
  const scope = useReportScope(parsed.success ? parsed.data : null);
  const view = useRecordedView(parsed.success && scope.status === "valid" ? parsed.data : null);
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
        description="The report type, client, scope or dates in this link could not be read, or the subscription, project or environment is not part of the selected client or not accessible to you. Open the report again from the Reports page."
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
  if (scope.status === "pending" || view.status === "pending")
    return (
      <div className="mx-auto max-w-5xl" role="status" aria-label="Recording the report">
        <LoadingBlock rows={6} />
      </div>
    );
  if (view.status === "failed")
    return (
      <EmptyState
        icon={FileBarChart}
        title="The report could not be opened"
        description={NOT_RECORDED}
        action={
          <div className="flex gap-2">
            <Button size="sm" onClick={view.retry}>
              Try again
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link href={href("/reports")}>Back to reports</Link>
            </Button>
          </div>
        }
      />
    );
  const meta = REPORT_TYPES[p.type];
  const clientName = p.client ? (clients.get(p.client)?.name ?? "Client") : "All clients";

  return (
    <article className="print-page mx-auto max-w-5xl">
      <ReportBody
        key={p.type}
        params={p}
        toolbar={(csv) => (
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
                          `${csv.name}${csv.partial ? "-partial" : ""}-${p.from}-${p.to}`,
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
                  disabled={exporting !== null}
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
            <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
              <div>
                <Logo />
                <h1 className="mt-4 text-2xl font-semibold tracking-tight">{meta.label}</h1>
                <p className="text-sm text-muted-foreground" data-testid="report-scope">
                  {[clientName, ...scope.labels, organization.name].join(" · ")}
                </p>
              </div>
              <dl className="text-right text-xs text-muted-foreground">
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
                {mode === "demo" && (
                  <div className="mt-1 font-medium text-warning">Synthetic demo data</div>
                )}
              </dl>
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
