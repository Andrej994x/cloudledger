"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { DataTable } from "@/components/shared/data-table";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useClientName,
  useGraphConnections,
  usePagedQuery,
  useDirectoryTitle,
} from "@/lib/data/hooks";
import { isRefined, useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useQueryParams } from "@/lib/data/use-query-param";
import { useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  checkAge,
  checkResult,
  checkTotal,
  CHECK_TEXT,
  DIRECTORY_CHECKS,
  objectHref,
  type CheckResult,
  type DirectoryCheck,
  type DirectoryFinding,
} from "@/lib/domain/directory-findings";
import { formatDate } from "@/lib/domain/format";
import { permissionAllows } from "@/lib/domain/high-impact-permissions";
import type { GraphConnection } from "@/lib/domain/types";
import { useAlertDays } from "./directory-view";
import { useDirectoryChecks } from "./identity-checks";
import { MissingDirectory } from "./missing-directory";

const ALL = "all";
export const isCheck = (v: string | null): v is DirectoryCheck =>
  (DIRECTORY_CHECKS as readonly string[]).includes(v ?? "");

/** The connected directories of the selected client, with the numbers of their checks. */
export function useCheckedDirectories() {
  const { clientId } = useScope();
  const graph = useGraphConnections(clientId);
  const checks = useDirectoryChecks(clientId);
  const now = useNow();
  const { stale_after_hours: staleAfter } = useWorkspace().organization.settings;
  // A disconnected directory is no longer read: nothing can be said about it now.
  const directories = useMemo(
    () => (graph.data ?? []).filter((c) => c.status !== "disabled"),
    [graph.data],
  );
  const results = (check: DirectoryCheck, only?: string | null) =>
    directories
      .filter((c) => !only || c.id === only)
      .flatMap((c) => {
        const n = checks.data?.get(c.id);
        return n
          ? [
              {
                connection: c,
                result: checkResult(check, c, n),
                old: checkAge(check, c, now, staleAfter),
              },
            ]
          : [];
      });
  return {
    clientId,
    directories,
    results,
    numbers: (connectionId: string) => checks.data?.get(connectionId),
    isLoading: graph.isLoading || checks.isLoading,
    error: graph.error ?? checks.error,
    refetch: () => {
      void graph.refetch();
      void checks.refetch();
    },
  };
}

/** What keeps an identity tab from showing anything; null when there is something to show. */
export function DirectoriesState({
  of: d,
}: {
  of: Pick<
    ReturnType<typeof useCheckedDirectories>,
    "directories" | "isLoading" | "error" | "refetch"
  >;
}) {
  if (d.error) return <ErrorState error={d.error} onRetry={d.refetch} />;
  if (d.isLoading) return <LoadingBlock rows={4} />;
  if (!d.directories.length)
    return (
      <EmptyState
        title="No connected directory"
        description="Checks of applications need a Microsoft Graph connection. Azure works without it."
      />
    );
  return null;
}

/** A directory belongs to the whole tenant, so the narrower scopes of the top bar do not apply. */
export function WholeTenantNote() {
  const scope = useScope();
  if (!isRefined(scope)) return null;
  return (
    <p className="mb-3 text-xs text-muted-foreground">
      A directory belongs to the whole client. The subscription, project or environment in the top
      bar does not narrow it.
    </p>
  );
}

/**
 * Applications that stand out by documented facts, one check at a time (Security). It is not
 * Microsoft's assessment and has no severity; each line says what was returned and when.
 */
export function IdentityFindings() {
  const title = useDirectoryTitle();
  const d = useCheckedDirectories();
  const [params, setParams] = useQueryParams();
  const alertDays = useAlertDays();
  const clientName = useClientName();
  const asked = params.get("check");
  const check: DirectoryCheck = isCheck(asked) ? asked : "expired";
  const wanted = params.get("connection");
  const chosen = d.directories.find((c) => c.id === wanted) ?? null;
  const list = usePagedQuery(
    ["directory", "findings", check, d.clientId, chosen?.id ?? null],
    (r, at) =>
      r.directoryFindings({ check, clientId: d.clientId, connectionId: chosen?.id ?? null, ...at }),
    { enabled: !wanted || !!chosen },
  );
  const columns = useColumns(check, d.directories, d.directories.length > 1 && !chosen);
  const state = DirectoriesState({ of: d });
  if (wanted && !chosen && !d.isLoading && !d.error)
    return <MissingDirectory id={wanted} onShowAll={() => setParams({ connection: null })} />;
  if (state) return state;
  const results = d.results(check, chosen?.id);
  const open = results.filter((r) => r.result.text || r.old);
  const text = CHECK_TEXT[check];
  return (
    <>
      <WholeTenantNote />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          value={check}
          onValueChange={(v) => setParams({ check: v })}
          aria-label="Identity check"
        >
          {DIRECTORY_CHECKS.map((k) => (
            <SegmentedItem key={k} value={k}>
              {CHECK_TEXT[k].short}
              <span className="ml-1.5 text-muted-foreground tabular-nums">
                {checkTotal(d.results(k, chosen?.id).map((r) => r.result))}
              </span>
            </SegmentedItem>
          ))}
        </Segmented>
        {d.directories.length > 1 && (
          <Select
            value={chosen?.id ?? ALL}
            onValueChange={(v) => setParams({ connection: v === ALL ? null : v })}
          >
            <SelectTrigger className="h-8 w-full sm:w-72" aria-label="Directory">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All {d.directories.length} directories</SelectItem>
              {d.directories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {!d.clientId && `${clientName(c.clientId)} · `}
                  {title(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <p className="mb-3 max-w-4xl text-sm text-muted-foreground">
        {text.about}
        {check === "expiring" && ` The period is ${alertDays} days.`} <DocsLink href={text.docs} />
      </p>
      {open.length > 0 && (
        <ul className="mb-3 grid gap-0.5 text-xs text-muted-foreground" aria-label="Not fully read">
          {open.map(({ connection: c, result, old }) => (
            <li key={c.id}>
              <span className="font-medium">{title(c)}:</span>{" "}
              {[result.text, old].filter(Boolean).join(" ")}
            </li>
          ))}
        </ul>
      )}
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <DataTable
          data={list.rows}
          columns={columns}
          isLoading={list.isLoading}
          busy={list.busy}
          getRowId={(f) => `${f.id}`}
          pagination={list.pagination}
          caption={text.label}
          empty={emptyText(
            results.map((r) => r.result),
            results.some((r) => r.old),
          )}
        />
      )}
    </>
  );
}

/** "None" only when everything was read, and "now" only when that read is current. */
const emptyText = (results: readonly CheckResult[], old: boolean): string =>
  results.some((r) => r.count === null)
    ? "Nothing is known yet: the lists behind this check have not been read completely."
    : results.some((r) => !r.complete)
      ? "None among the applications that were read."
      : old
        ? "None in the last complete read, which is not current."
        : "None in the last complete read.";

export function DocsLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
    >
      Microsoft Learn
      <ExternalLink aria-hidden className="size-3" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function useColumns(
  check: DirectoryCheck,
  directories: readonly GraphConnection[],
  withDirectory: boolean,
): ColumnDef<DirectoryFinding>[] {
  const title = useDirectoryTitle();
  const href = useHref();
  const clientName = useClientName();
  return useMemo(() => {
    const top = "align-top";
    const directory = new Map(directories.map((c) => [c.id, title(c)]));
    const evidence: Record<DirectoryCheck, string> = {
      expired: "Credentials",
      expiring: "Credentials",
      no_owner: "Owners of the app registration",
      high_impact: "Granted to the enterprise application",
    };
    return [
      {
        id: "application",
        header: "Application",
        cell: ({ row: { original: f } }) => (
          <div className="min-w-48">
            <Link
              href={href(objectHref(f))}
              className="font-medium wrap-anywhere text-primary hover:underline"
            >
              {f.displayName ?? "Name not returned"}
            </Link>
            <p className="text-xs text-muted-foreground">
              {f.type === "application" ? "App registration" : "Enterprise application"}
            </p>
          </div>
        ),
        meta: { className: top },
      },
      {
        id: "evidence",
        header: evidence[check],
        cell: ({ row: { original: f } }) => <Evidence finding={f} />,
        meta: { className: `${top} min-w-64` },
      },
      ...(withDirectory
        ? [
            {
              id: "directory",
              header: "Directory",
              cell: ({ row: { original: f } }: { row: { original: DirectoryFinding } }) => (
                <div className="text-xs">
                  <p className="wrap-anywhere">{directory.get(f.connectionId) ?? "Directory"}</p>
                  <p className="text-muted-foreground">{clientName(f.clientId)}</p>
                </div>
              ),
              meta: { className: `${top} min-w-40` },
            },
          ]
        : []),
      {
        id: "observed",
        header: "Read",
        cell: ({ row: { original: f } }) => (
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            {f.observedAt ? formatDate(f.observedAt) : "Not known"}
          </span>
        ),
        meta: { className: top },
      },
    ];
  }, [check, clientName, directories, title, href, withDirectory]);
}

function Evidence({ finding: f }: { finding: DirectoryFinding }) {
  if (f.check === "no_owner")
    return (
      <span className="text-sm">
        None returned
        {f.lastOwnerRemovedAt && (
          <span className="block text-xs text-muted-foreground">
            An earlier read had an owner; the one of {formatDate(f.lastOwnerRemovedAt)} had none
          </span>
        )}
      </span>
    );
  if (f.check === "high_impact")
    return (
      <ul className="grid gap-1">
        {f.permissions.map((p) => (
          <li key={p.permission} className="text-sm wrap-anywhere">
            <span className="font-medium">{p.permission}</span>
            <span className="block text-xs text-muted-foreground">
              {[permissionAllows(p.permission), p.grantedAt && `Granted ${formatDate(p.grantedAt)}`]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </li>
        ))}
      </ul>
    );
  return (
    <ul className="grid gap-1 text-sm">
      {f.credentials.map((k, i) => (
        <li key={k.keyId ?? i} className="flex flex-wrap items-baseline gap-x-2">
          <span className="wrap-anywhere">
            {k.kind === "certificate" ? "Certificate" : "Client secret"}
            {k.displayName && ` ${k.displayName}`}
          </span>
          <Badge variant="warning">
            {f.check === "expired" ? "Expired" : "Ends"} {formatDate(k.endAt)}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
