"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ScrollText } from "lucide-react";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClientMap, useRepoQuery } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useRepository } from "@/lib/data/workspace-context";
import { formatDate } from "@/lib/domain/format";
import { REPORT_REQUEST_LABELS } from "@/features/reports/report-types";
import type { AuditEntry } from "@/lib/domain/types";

const PAGE_SIZE = 50;
const ALL = "__all__";

/** Entities audited by `private.audit_row_change` plus explicit application events. */
const ENTITIES = [
  "organization",
  "client",
  "member",
  "invitation",
  "connection",
  "budget",
  "governance_policy",
  "project",
  "classification_rule",
] as const;
export const AUDIT_ACTIONS = [
  ...ENTITIES.flatMap((e) => [`${e}.created`, `${e}.updated`, `${e}.deleted`]),
  "connection.validated",
  "connection.credentials_replaced",
  "connection.credentials_revoked",
  "connection.subscriptions_selected",
  "sync.requested",
  "classification.applied",
  "finding.status_changed",
  "recommendation.status_changed",
  "monitor_alert.status_changed",
  "report.generated",
  "report.exported",
  "settings.updated",
  "demo.seeded",
  "demo.reset",
].sort();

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

/** Shown first on a phone. */
const NARROW_ORDER = ["createdAt", "action", "details"];

export function AuditPage() {
  const can = useCan();
  const { clientId } = useScope();
  const repo = useRepository();
  const clients = useClientMap();
  const [action, setAction] = useState<string>(ALL);
  const [page, setPage] = useState(1);
  const query = { clientId, action: action === ALL ? null : action };
  const logs = useRepoQuery(["audit", query, page], (r) =>
    r.listAuditLogs({ ...query, page, pageSize: PAGE_SIZE }),
  );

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
        cell: ({ getValue }) => (
          <Badge variant="outline" className="font-mono text-[11px]">
            {String(getValue())}
          </Badge>
        ),
      },
      {
        id: "client",
        header: "Client",
        enableSorting: false,
        accessorFn: (a) => (a.clientId ? (clients.get(a.clientId)?.name ?? "—") : "Organization"),
      },
      {
        id: "details",
        header: "Details",
        enableSorting: false,
        cell: ({ row }) => (
          <span className="block max-w-md min-w-48 text-xs wrap-anywhere text-muted-foreground">
            {describeMetadata(row.original.metadata, row.original.action)}
          </span>
        ),
      },
    ],
    [clients],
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
          description="Owners, administrators and security analysts can review audit events."
        />
      </>
    );

  return (
    <>
      <PageHeader
        scoped="client"
        title="Audit log"
        description="Append-only record of who changed what. Entries are written by the database, cannot be edited or deleted by users, and are kept for the retention period in Settings."
      />
      <FilterBar>
        <Select
          value={action}
          onValueChange={(v) => {
            setAction(v);
            setPage(1);
          }}
        >
          <SelectTrigger className="h-8 w-64" aria-label="Action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All actions</SelectItem>
            {AUDIT_ACTIONS.map((a) => (
              <SelectItem key={a} value={a}>
                {a}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto">
          <ExportCsvButton<AuditEntry>
            name="audit-log"
            load={async () => {
              const out: AuditEntry[] = [];
              for (let p = 1; p <= 25; p++) {
                const res = await repo.listAuditLogs({ ...query, page: p, pageSize: 200 });
                out.push(...res.rows);
                if (out.length >= res.total || res.rows.length === 0) break;
              }
              return out;
            }}
            columns={[
              { header: "When", value: (a) => a.createdAt },
              { header: "Actor", value: (a) => a.actorLabel },
              { header: "Action", value: (a) => a.action },
              { header: "Target type", value: (a) => a.targetType },
              { header: "Target id", value: (a) => a.targetId ?? "" },
              {
                header: "Client",
                value: (a) => (a.clientId ? (clients.get(a.clientId)?.name ?? "") : ""),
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
          data={logs.data?.rows ?? []}
          columns={columns}
          narrowOrder={NARROW_ORDER}
          isLoading={logs.isLoading}
          getRowId={(a) => a.id}
          empty="No audit events match."
          dense
          pagination={{
            page,
            pageSize: PAGE_SIZE,
            total: logs.data?.total ?? 0,
            onPageChange: setPage,
          }}
          caption="Audit events"
        />
      )}
    </>
  );
}
