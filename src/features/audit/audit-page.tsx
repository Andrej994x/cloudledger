"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ScrollText } from "lucide-react";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState } from "@/components/shared/states";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { fetchAllRows } from "@/lib/data/fetch-all";
import { useClientName, usePagedQuery } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useAllClientsAccess, useCan, useRepository } from "@/lib/data/workspace-context";
import { formatDate } from "@/lib/domain/format";
import { REPORT_REQUEST_LABELS, REPORT_TYPES } from "@/features/reports/report-types";
import { DetailLine, DetailsPopover } from "@/features/shared/read-details";
import { AUDIT_ACTIONS, auditActionLabel } from "@/lib/domain/audit-labels";
import type { AuditEntry } from "@/lib/domain/types";
import { ROLE_LABELS } from "@/lib/permissions";

const ALL = "__all__";

/** Metadata is shown as compact key/value text; it never contains secrets (see SECURITY.md). */
function describeMetadata(m: Record<string, unknown>, action?: string): string {
  // OD-30-5: a report record is a request (opened from Reports, CSV download requested, print
  // or PDF requested), never a completed download or print.
  if (action === "report.generated" && typeof m.format === "string") {
    const request = REPORT_REQUEST_LABELS[m.format as keyof typeof REPORT_REQUEST_LABELS];
    const rest = Object.entries(m)
      .filter(([k, v]) => k !== "format" && v !== null && v !== undefined && typeof v !== "object")
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${String(v)}`);
    return [request ?? `format: ${m.format}`, ...rest].join(" · ");
  }
  const changes = m.changes;
  if (changes && typeof changes === "object" && !Array.isArray(changes)) {
    return `Changed: ${Object.keys(changes).join(", ")}`;
  }
  return Object.entries(m)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(" · ");
}

/** Fields whose values are CloudLedger's own codes, never a name someone typed. */
const CODE_FIELDS = new Set(["type", "kind", "format", "role", "from", "to", "result", "status"]);
/** An identifier or a flag of the system says nothing to a reader; both stay in the details. */
const isTechnical = (key: string, value: unknown) =>
  /(^|_)ids?$/.test(key) ||
  key === "demo" ||
  key === "is_demo" ||
  (typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value));

const words = (x: string) => x.replaceAll("_", " ");

/** The name the pages use for a stored code; any other value stays as it is. */
const CODE_NAMES: Record<string, Record<string, string>> = {
  provider: { azure: "Azure", microsoft_graph: "Microsoft Graph" },
  role: ROLE_LABELS,
  report_type: Object.fromEntries(Object.entries(REPORT_TYPES).map(([k, t]) => [k, t.label])),
};
const readable = (key: string, value: unknown) =>
  typeof value !== "string"
    ? value
    : (CODE_NAMES[key]?.[value] ?? (CODE_FIELDS.has(key) ? words(value) : value));

/**
 * What the entry is about, in words: the name of the object first, then what changed. Null when
 * only technical values were recorded.
 */
function auditSummary(a: AuditEntry): string | null {
  const m = Object.fromEntries(
    Object.entries(a.metadata).filter(([k, v]) => k === "changes" || !isTechnical(k, v)),
  );
  const { name, changes, ...rest } = m;
  const parts: string[] = [];
  if (typeof name === "string" && name) parts.push(name);
  if (changes && typeof changes === "object" && !Array.isArray(changes))
    parts.push(`changed ${Object.keys(changes).map(words).join(", ")}`);
  else {
    if (typeof rest.from === "string" && typeof rest.to === "string") {
      parts.push(`${words(rest.from)} → ${words(rest.to)}`);
      delete rest.from;
      delete rest.to;
    }
    const plain = describeMetadata(
      Object.fromEntries(Object.entries(rest).map(([k, v]) => [words(k), readable(k, v)])),
      a.action,
    );
    if (plain) parts.push(plain);
  }
  return parts.join(" · ") || null;
}

/** The entry as stored: the action's own name, its target and all recorded values. */
function AuditDetails({ entry: a }: { entry: AuditEntry }) {
  const values = Object.entries(a.metadata).filter(([, v]) => v !== null && v !== undefined);
  return (
    <DetailsPopover title={auditActionLabel(a.action)} label="Details" className="shrink-0">
      <dl className="grid gap-1.5 text-xs">
        <DetailLine label="Action">
          <code>{a.action}</code>
        </DetailLine>
        <DetailLine label="Target">
          <code>
            {a.targetType}
            {a.targetId ? ` ${a.targetId}` : ""}
          </code>
        </DetailLine>
        {values.map(([k, v]) => (
          <DetailLine key={k} label={k}>
            <code className="whitespace-pre-wrap">
              {typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)}
            </code>
          </DetailLine>
        ))}
      </dl>
    </DetailsPopover>
  );
}

/** The database returns only these entries to a member limited to some clients. */
const LIMITED =
  "Your access is limited to some clients, so you see only their entries. Changes to members, settings and the organization, and entries of deleted clients, are not shown.";

/** Shown first on a phone. */
const NARROW_ORDER = ["createdAt", "action", "details"];

export function AuditPage() {
  const can = useCan();
  const everything = useAllClientsAccess();
  const { clientId } = useScope();
  const repo = useRepository();
  const clientName = useClientName();
  const [action, setAction] = useState<string>(ALL);
  const query = { clientId, action: action === ALL ? null : action };
  const logs = usePagedQuery(["audit", query], (r, at) => r.listAuditLogs({ ...query, ...at }));

  const columns = useMemo<ColumnDef<AuditEntry>[]>(
    () => [
      {
        accessorKey: "createdAt",
        header: "When",
        enableSorting: false,
        cell: ({ getValue }) => (
          <span className="whitespace-nowrap tabular-nums">
            {formatDate(getValue() as string, { time: true })}
          </span>
        ),
      },
      {
        accessorKey: "actorLabel",
        header: "Actor",
        enableSorting: false,
        meta: { className: "min-w-32 wrap-anywhere" },
      },
      {
        accessorKey: "action",
        header: "Action",
        enableSorting: false,
        meta: { className: "min-w-40" },
        cell: ({ getValue }) => (
          <span className="font-medium">{auditActionLabel(String(getValue()))}</span>
        ),
      },
      {
        id: "client",
        header: "Client",
        enableSorting: false,
        accessorFn: (a) => (a.clientId ? clientName(a.clientId) : "Organization"),
      },
      {
        id: "details",
        header: "Details",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex min-w-56 items-center justify-between gap-3 text-xs">
            <span className="min-w-0 wrap-anywhere text-muted-foreground">
              {auditSummary(row.original)}
            </span>
            <AuditDetails entry={row.original} />
          </div>
        ),
      },
    ],
    [clientName],
  );

  // The page keeps its heading when the role may not view it (O-03), so it is still
  // identifiable to screen readers and the restriction is explained under it.
  if (!can("audit.view"))
    return (
      <>
        <PageHeader title="Audit log" />
        <EmptyState
          icon={ScrollText}
          title="Your role cannot view the audit log"
          description="Owners and administrators can review audit events."
        />
      </>
    );

  return (
    <>
      <PageHeader
        scoped="client"
        title="Audit log"
        description="Who changed what in CloudLedger. Nobody can edit or delete an entry."
      />
      {!everything && (
        <p role="note" className="mb-4 text-xs text-muted-foreground" data-testid="audit-limited">
          {LIMITED}
        </p>
      )}
      <FilterBar>
        <Select value={action} onValueChange={setAction}>
          <SelectTrigger className="h-8 w-64" aria-label="Action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All actions</SelectItem>
            {AUDIT_ACTIONS.map((a) => (
              <SelectItem key={a} value={a}>
                {auditActionLabel(a)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto">
          <ExportCsvButton<AuditEntry>
            name="audit-log"
            disabled={!logs.total}
            load={() => fetchAllRows((at) => repo.listAuditLogs({ ...query, ...at }))}
            columns={[
              { header: "When", value: (a) => a.createdAt },
              { header: "Actor", value: (a) => a.actorLabel },
              { header: "Action", value: (a) => a.action },
              { header: "Action name", value: (a) => auditActionLabel(a.action) },
              { header: "Target type", value: (a) => a.targetType },
              { header: "Target id", value: (a) => a.targetId ?? "" },
              {
                header: "Client",
                value: (a) => (a.clientId ? clientName(a.clientId) : "Organization"),
              },
              { header: "Details", value: (a) => describeMetadata(a.metadata, a.action) },
            ]}
          />
        </div>
      </FilterBar>
      {logs.error ? (
        <ErrorState error={logs.error} onRetry={() => void logs.refetch()} />
      ) : (
        <DataTable
          data={logs.rows}
          columns={columns}
          narrowOrder={NARROW_ORDER}
          isLoading={logs.isLoading}
          busy={logs.busy}
          getRowId={(a) => a.id}
          empty="No audit events match."
          dense
          pagination={logs.pagination}
          caption="Audit events"
        />
      )}
    </>
  );
}
