"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink, Info } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { DataTable } from "@/components/shared/data-table";
import { DETAILED_PAGE_SIZE, useListKey } from "@/lib/use-page";
import { ExportCsvButton, FilterBar, SearchInput } from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MsBadge,
  MsValue,
  MsWords,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  ResourceRef,
  recordCsvBase,
  useClientColumn,
  useProviderRecords,
  useResourcesByKey,
  armName,
  WordsNote,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSubscriptions } from "@/lib/data/hooks";
import { formatDate, formatNumber } from "@/lib/domain/format";
import { Fact, RecordPanel, RecordSection, TechnicalDetails } from "@/features/shared/record-panel";
import { ARM_SCOPE_LABEL, type ArmScopeLevel } from "@/lib/domain/arm-scope";
import { typeLabel } from "@/lib/domain/resource-types";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";
import { CopyId } from "@/components/shared/copy-id";

const str = (v: unknown) => (typeof v === "string" ? v : null);
const STATE_VARIANT: Record<string, "danger" | "warning" | "success" | "outline"> = {
  NonCompliant: "danger",
  Error: "warning",
  Conflicting: "warning",
  Compliant: "success",
};

/** "Default" alone would not say that the effect is applied. */
const ENFORCEMENT = { Default: "Enforced" };

/** Microsoft's state counts as returned, e.g. "Non-compliant 3 · Compliant 7"; never a percentage. */
function StateCounts({ counts }: { counts: unknown }) {
  if (!counts || typeof counts !== "object")
    return <span className="text-muted-foreground">No state records returned</span>;
  const entries = Object.entries(counts as Record<string, number>).sort((a, b) => b[1] - a[1]);
  return (
    <div className="flex flex-wrap gap-1">
      {entries.map(([state, n]) => (
        <MsBadge
          key={state}
          value={state}
          variant={STATE_VARIANT[state] ?? "outline"}
          after={` ${formatNumber(n)}`}
        />
      ))}
    </div>
  );
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The definition's name as Microsoft returned it, when that is a name and not only an id. */
function policyTitle(r: ProviderRecord): string | null {
  const title = r.title ?? str(r.data.definitionName);
  return title && !GUID.test(title) ? title : null;
}

/**
 * LIM-POLICY-ID: policy state records carry the definition's id, not its display name. What is
 * shown is Microsoft's own value and says what it is; no name is made up from it.
 */
export function PolicyName({ r }: { r: ProviderRecord }) {
  const title = policyTitle(r);
  if (title) return <p className="font-medium wrap-anywhere">{title}</p>;
  const reference = str(r.data.definitionReferenceId);
  const id = r.title ?? str(r.data.definitionName);
  if (!reference && id && GUID.test(id))
    return (
      <p className="flex flex-wrap items-center gap-x-1">
        <span className="text-muted-foreground">Policy definition</span>
        <CopyId id={id} label="policy definition ID" />
      </p>
    );
  return (
    <p className="wrap-anywhere">
      <span className="text-muted-foreground">
        {reference ? "Microsoft reference: " : id ? "Policy definition id: " : ""}
      </span>
      <span className={reference || id ? "font-mono" : "text-muted-foreground"}>
        {reference ?? id ?? "Not reported"}
      </span>
    </p>
  );
}

/** Microsoft's compliance states of a listed record, as its documentation describes them. */
const COMPLIANCE_MEANING: Record<string, string> = {
  NonCompliant:
    "Azure Policy evaluated this resource and found that it does not comply with the policy.",
  Error:
    "Azure Policy could not finish the evaluation because of an error in the policy or in the evaluation itself. It does not say whether the resource complies.",
  Conflicting:
    "Two or more policy assignments in the same scope contradict each other for this resource.",
};

/** What an effect does, as Microsoft documents it. An effect not listed is shown without a text. */
const EFFECT_MEANING: Record<string, string> = {
  audit: "Records it. Blocks and changes nothing.",
  auditifnotexists:
    "Records that a related resource or setting the policy asks for is missing. Blocks and changes nothing.",
  deny: "Blocks a new or changed resource that does not meet the rule. An existing one is only marked.",
  deployifnotexists:
    "Can deploy what is missing when a resource is created or changed; an existing one needs a remediation task in Azure.",
  modify:
    "Can change tags or properties when a resource is created or changed; an existing one needs a remediation task in Azure.",
};

const DOCS = "https://learn.microsoft.com/azure/governance/policy";

/** "View details" of one policy state: the resource and the result first, IDs last. */
export function PolicyStateDetails({
  r,
  assignment,
  enforcement,
  resource,
  subscription,
}: {
  r: ProviderRecord;
  /** The assignment's display name, or its own name when Microsoft returned no other. */
  assignment: string;
  /** Microsoft's enforcement mode of the assignment, when the assignment could be read. */
  enforcement: string | null;
  resource: ReactNode;
  subscription: string;
}) {
  const [open, setOpen] = useState(false);
  const title = policyTitle(r);
  const reference = str(r.data.definitionReferenceId);
  const effect = str(r.data.definitionAction);
  const type = str(r.data.resourceType);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`View details: ${title ?? reference ?? "Policy record"} on ${armName(r.resourceKey) || "a resource"}`}
        className="inline-flex min-h-6 items-center gap-1 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-8"
      >
        <Info aria-hidden className="size-3.5 shrink-0" />
        View details
      </button>
      {open && (
        <RecordPanel
          recordId={r.id}
          onClose={() => setOpen(false)}
          title={title ?? `Azure Policy result for ${armName(r.resourceKey) || "a resource"}`}
          badges={
            <>
              <MsBadge value={r.state} variant={STATE_VARIANT[r.state ?? ""] ?? "outline"} />
              <NotReturnedBadge since={r.notReturnedSince} />
            </>
          }
          subtitle={
            <span className="flex flex-wrap items-center gap-x-1.5">
              {resource}
              {type && <span title={type}>· {typeLabel(type)}</span>}
            </span>
          }
          workflow={null}
          more={
            <TechnicalDetails
              ids={[
                ["Compliance state (Microsoft)", r.state],
                ["Enforcement mode (Microsoft)", enforcement],
                ["Policy definition ID", str(r.data.definitionId) ?? str(r.data.definitionName)],
                ["Effect (Microsoft)", effect],
                ["Policy reference in the initiative", reference],
                ["Initiative (policy set) ID", str(r.data.setDefinitionId)],
                ["Assignment ID", str(r.data.assignmentId)],
                ["Resource ID", r.resourceKey],
              ]}
            />
          }
        >
          <RecordSection title="What the result means">
            <p>
              {COMPLIANCE_MEANING[r.state ?? ""] ??
                "Microsoft returned this state without a description CloudLedger knows."}
            </p>
            <p className="mt-1 text-muted-foreground">
              Microsoft&apos;s record does not say which property caused it or how to fix it. The
              Azure portal shows the reason under Policy → Compliance.
            </p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <DocsLink href={`${DOCS}/how-to/determine-non-compliance`}>
                Find the reason (Microsoft)
              </DocsLink>
              <DocsLink href={`${DOCS}/concepts/compliance-states`}>
                Compliance states (Microsoft)
              </DocsLink>
            </div>
          </RecordSection>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Fact label="Policy" className="sm:col-span-2">
              <PolicyName r={r} />
              {!title && <p className="text-xs text-muted-foreground">{POLICY_NAME_NOTE}</p>}
            </Fact>
            <Fact label="Assignment">{assignment}</Fact>
            <Fact label="Enforcement of the assignment">
              {enforcement === "DoNotEnforce"
                ? "Not enforced: evaluated, its effect is not applied"
                : enforcement === "Default"
                  ? ENFORCEMENT.Default
                  : (enforcement ?? "Not known: the assignment was not returned")}
            </Fact>
            <Fact label="Effect" className="sm:col-span-2">
              <MsWords value={effect} />
              {effect && EFFECT_MEANING[effect.toLowerCase()] && (
                <p className="text-xs text-muted-foreground">
                  {EFFECT_MEANING[effect.toLowerCase()]}
                </p>
              )}
            </Fact>
            <Fact label="Evaluated">
              {r.providerTime
                ? `${formatDate(r.providerTime, { time: true })} UTC`
                : "Not reported"}
            </Fact>
            <Fact label="Subscription">{subscription}</Fact>
          </dl>
        </RecordPanel>
      )}
    </>
  );
}

function DocsLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-h-6 items-center gap-1 font-medium text-primary hover:underline"
    >
      {children} <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

/** What Microsoft returned about the assignment of a policy state: its name and enforcement. */
export function policyAssignmentOf(r: ProviderRecord, assignments: readonly ProviderRecord[]) {
  const id = (str(r.data.assignmentId) ?? "").toLowerCase();
  // Both records carry Microsoft's id of the assignment, so the match is exact.
  const a = id ? assignments.find((x) => x.externalId.toLowerCase() === id) : undefined;
  return {
    name: a?.title ?? str(r.data.assignmentName) ?? "Not reported",
    enforcement: str(a?.data.enforcementMode),
  };
}

const POLICY_NAME_NOTE =
  "Microsoft's policy state records contain the policy's id and reference, not its display name. CloudLedger does not read policy definitions, so the name is not available here.";

/**
 * C5: Azure Policy compliance as Microsoft evaluates it: per assignment the counts of policy
 * state records by compliance state (no percentage), and the NonCompliant, Error and Conflicting
 * records themselves. CloudLedger does not evaluate policy, trigger evaluations or remediate.
 */
export function AzurePolicy({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("policy", ["policy_assignment", "policy_state"], view);
  const connections = useConnectionsLookup(clientId);
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const assignments = records.rows.filter((r) => r.source === "policy_assignment");
  const states = records.rows.filter((r) => r.source === "policy_state");
  const assignmentName = (r: ProviderRecord) => policyAssignmentOf(r, assignments).name;
  const resources = useResourcesByKey(states.map((r) => r.resourceKey));
  const [search, setSearch] = useState("");
  const listKey = useListKey(view, search);
  const q = search.trim().toLowerCase();
  const shownStates = states.filter(
    (r) =>
      !q ||
      [r.title, r.resourceKey, str(r.data.definitionReferenceId), assignmentName(r)]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const assignmentColumns: ColumnDef<ProviderRecord>[] = [
    {
      id: "name",
      header: "Assignment",
      accessorFn: (r) => r.title ?? "",
      meta: { className: "min-w-48" },
      cell: ({ row: { original: r } }) => (
        <div className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{r.title ?? "Not reported"}</span>
            <NotReturnedBadge since={r.notReturnedSince} />
          </div>
          {r.data.assignmentVisible === false && (
            <p className="text-xs text-muted-foreground">
              Assigned above the subscription; definition not readable here
            </p>
          )}
        </div>
      ),
    },
    ...clientColumn,
    {
      id: "subscription",
      header: "Subscription",
      accessorFn: (r) => subName.get(r.subscriptionId) ?? "",
      cell: ({ row: { original: r } }) => subName.get(r.subscriptionId) ?? "Subscription",
    },
    {
      id: "scope",
      header: "Scope",
      accessorFn: (r) => str(r.data.scopeLevel) ?? "",
      cell: ({ row: { original: r } }) => {
        const level = str(r.data.scopeLevel);
        return <MsValue value={level && (ARM_SCOPE_LABEL[level as ArmScopeLevel] ?? level)} />;
      },
    },
    {
      id: "enforcement",
      header: "Enforcement",
      accessorFn: (r) => str(r.data.enforcementMode) ?? "",
      cell: ({ row: { original: r } }) =>
        r.data.enforcementMode === "Default" ? (
          <span title="Microsoft's value: Default">{ENFORCEMENT.Default}</span>
        ) : (
          <MsWords value={r.data.enforcementMode} />
        ),
    },
    {
      id: "counts",
      header: "Records by compliance state",
      cell: ({ row: { original: r } }) => <StateCounts counts={r.data.stateCounts} />,
    },
  ];
  const stateColumns: ColumnDef<ProviderRecord>[] = [
    {
      id: "state",
      header: "Compliance state",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => (
        <div className="flex flex-wrap gap-1">
          <MsBadge value={r.state} variant={STATE_VARIANT[r.state ?? ""] ?? "outline"} />
          <NotReturnedBadge since={r.notReturnedSince} />
        </div>
      ),
    },
    {
      id: "resource",
      header: "Resource",
      accessorFn: (r) => armName(r.resourceKey),
      cell: ({ row: { original: r } }) => (
        <ResourceRef clientId={r.clientId} resourceKey={r.resourceKey} resources={resources} />
      ),
    },
    ...clientColumn,
    {
      id: "policy",
      header: "Policy",
      accessorFn: (r) => r.title ?? "",
      meta: { className: "min-w-48" },
      cell: ({ row: { original: r } }) => (
        <div className="min-w-0 text-xs">
          <PolicyName r={r} />
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="min-w-0 wrap-anywhere text-muted-foreground">
              Assignment: {assignmentName(r)}
            </span>
            <PolicyStateDetails
              r={r}
              assignment={assignmentName(r)}
              enforcement={policyAssignmentOf(r, assignments).enforcement}
              resource={
                <ResourceRef
                  clientId={r.clientId}
                  resourceKey={r.resourceKey}
                  resources={resources}
                />
              }
              subscription={subName.get(r.subscriptionId) ?? "Subscription"}
            />
          </div>
        </div>
      ),
    },
    {
      id: "time",
      header: "Evaluated",
      accessorFn: (r) => r.providerTime ?? "",
      cell: ({ row: { original: r } }) =>
        r.providerTime ? formatDate(r.providerTime, { time: true }) : "Not reported",
    },
  ];

  return (
    <section aria-label="Azure Policy">
      <CapabilityReadState
        capability="policy"
        provider="Azure Policy"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/governance/policy/how-to/get-compliance-data"
        about={
          <>
            <p>
              Azure Policy compliance as Microsoft evaluated it. Counts are numbers of policy state
              records per compliance state, as returned; CloudLedger does not compute a compliance
              percentage, evaluate policies or remediate. Only Non-compliant, Error and Conflicting
              records are listed individually.
            </p>
            <WordsNote
              values={records.rows.flatMap((r) => [
                r.state,
                r.data.enforcementMode,
                ...Object.keys(r.data.stateCounts ?? {}),
              ])}
              own={ENFORCEMENT}
            />
          </>
        }
      />
      <ScopeNotice
        filter={records.scopeFilter}
        note="Assignments belong to a subscription or a scope above it and are not shown in a project or environment scope."
      />
      <FilterBar>
        <RecordViewSelect id="policy-view" value={view} onChange={setView} />
        <div className="ml-auto flex gap-2">
          <ExportCsvButton<ProviderRecord>
            name="policy-assignments"
            disabled={!assignments.length}
            load={() => assignments}
            columns={[
              { header: "Assignment", value: (r) => r.title ?? "" },
              { header: "Scope", value: (r) => str(r.data.scope) ?? "" },
              { header: "Enforcement mode", value: (r) => str(r.data.enforcementMode) ?? "" },
              {
                header: "State counts",
                value: (r) =>
                  Object.entries((r.data.stateCounts as Record<string, number> | null) ?? {})
                    .map(([k, v]) => `${k}=${v}`)
                    .join("; "),
              },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && records.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="policy"
          connections={connections}
          source="Azure Policy"
          none="No policy assignments returned"
        />
      ) : (
        <>
          <DataTable
            data={assignments}
            filterKey={listKey}
            columns={assignmentColumns}
            isLoading={records.isLoading}
            getRowId={(r) => r.id}
            empty="No assignments in this view."
            pageSize={DETAILED_PAGE_SIZE}
            caption="Policy assignments"
          />
          <h3 className="mt-6 mb-2 text-sm font-semibold">
            Non-compliant, Error and Conflicting records
          </h3>
          {states.some((r) => !policyTitle(r)) && (
            <p className="mb-3 text-xs text-muted-foreground" data-testid="policy-name-note">
              {POLICY_NAME_NOTE}
            </p>
          )}
          <FilterBar>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search policy, resource, assignment…"
            />
            <div className="ml-auto">
              <ExportCsvButton<ProviderRecord>
                name="policy-states"
                disabled={!shownStates.length}
                load={() => shownStates}
                columns={[
                  { header: "Compliance state", value: (r) => r.state ?? "" },
                  { header: "Resource id", value: (r) => r.resourceKey ?? "" },
                  { header: "Policy definition", value: (r) => r.title ?? "" },
                  {
                    header: "Microsoft reference",
                    value: (r) => str(r.data.definitionReferenceId) ?? "",
                  },
                  { header: "Assignment name", value: assignmentName },
                  { header: "Assignment", value: (r) => str(r.data.assignmentId) ?? "" },
                  { header: "Evaluated", value: (r) => r.providerTime ?? "" },
                  ...recordCsvBase((id) => subName.get(id) ?? id),
                ]}
              />
            </div>
          </FilterBar>
          <DataTable
            data={shownStates}
            filterKey={listKey}
            columns={stateColumns}
            isLoading={records.isLoading}
            getRowId={(r) => r.id}
            empty="Microsoft returned no Non-compliant, Error or Conflicting records in this view."
            pageSize={DETAILED_PAGE_SIZE}
            caption="Policy state records"
          />
        </>
      )}
    </section>
  );
}
