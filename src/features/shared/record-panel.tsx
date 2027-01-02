"use client";

import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { ChevronRight, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CopyId } from "@/components/shared/copy-id";
import { HistoryTimeline } from "@/components/shared/history";
import { LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useMemberName, useMembers } from "@/lib/data/hooks";
import type { HistoryEntry } from "@/lib/domain/types";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/utils";

/**
 * One record of a list, opened beside it. Every module shows the same order: what it is and how it
 * stands, what Microsoft says and what can be done, your team's part, then the technical side and
 * the history. Your team's part stands beside the text on a wide screen, and Save is always in
 * sight.
 */

export interface WorkflowInput<S extends string> {
  status?: S;
  note?: string | null;
  assignedTo?: string | null;
}

export interface RecordWorkflow<S extends string> {
  /** Prefix of the field ids, for example "rec". */
  id: string;
  status: S;
  assignedTo: string | null;
  statuses: readonly S[];
  labels: Record<S, string>;
  /** What each status says, and what it does not change at Microsoft. */
  meaning: Record<S, string>;
  /** The Microsoft service that keeps its own state, for example "Azure Advisor". */
  service: string;
  /** Why this person cannot change it; null when they can. */
  locked: string | null;
  update: UseMutationResult<unknown, Error, WorkflowInput<S>>;
}

interface Draft<S extends string> {
  record: string;
  status?: S;
  /** Undefined: unchanged; null: nobody. */
  assignedTo?: string | null;
  note: string;
}

const NOBODY = "__none__";

export function RecordPanel<S extends string>({
  recordId,
  onClose,
  badges,
  title,
  subtitle,
  workflow,
  children,
  more,
}: {
  /** The panel is open as long as it is rendered. */
  recordId: string;
  onClose: () => void;
  badges: ReactNode;
  title: string;
  subtitle: ReactNode;
  workflow: RecordWorkflow<S> | null;
  /** What it says and what can be done. */
  children: ReactNode;
  /** Technical details and history; `leave` asks before unsaved changes are lost. */
  more: ReactNode | ((leave: (go: () => void) => void) => ReactNode);
}) {
  const [stored, setDraft] = useState<Draft<S>>({ record: "", note: "" });
  // What was typed for one record is never applied to another one.
  const draft: Draft<S> = stored.record === recordId ? stored : { record: recordId, note: "" };
  const change = (patch: Partial<Draft<S>>) => setDraft({ ...draft, ...patch });
  const input: WorkflowInput<S> = workflow
    ? {
        ...(draft.status !== undefined &&
          draft.status !== workflow.status && { status: draft.status }),
        ...(draft.assignedTo !== undefined &&
          draft.assignedTo !== workflow.assignedTo && { assignedTo: draft.assignedTo }),
        ...(draft.note.trim() && { note: draft.note.trim() }),
      }
    : {};
  const editable = !!workflow && workflow.locked === null;
  const dirty = editable && Object.keys(input).length > 0;
  const { guard, dialog } = useUnsavedGuard(dirty);
  const saving = !!workflow?.update.isPending;
  return (
    <Sheet open onOpenChange={(open) => !open && guard(onClose)}>
      <SheetContent className={cn("sm:max-w-xl", workflow ? "lg:max-w-4xl" : "lg:max-w-2xl")}>
        <SheetHeader>
          <div className="flex flex-wrap items-center gap-2">{badges}</div>
          <SheetTitle className="mt-1.5 wrap-anywhere">{title}</SheetTitle>
          <SheetDescription asChild>
            <div>{subtitle}</div>
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <div
            className={cn(
              "grid gap-5",
              workflow && "grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,1fr)_19rem] lg:gap-x-7",
            )}
          >
            <div className="min-w-0 space-y-5">{children}</div>
            {workflow && (
              <WorkflowForm
                key={recordId}
                workflow={workflow}
                draft={draft}
                onChange={change}
                disabled={saving}
              />
            )}
            <div className="min-w-0 space-y-5">
              {typeof more === "function" ? more(guard) : more}
            </div>
          </div>
        </SheetBody>
        {editable && (
          <SheetFooter>
            <p role="status" className="mr-auto text-xs text-muted-foreground">
              {!dirty ? (
                ""
              ) : workflow.update.isError && !saving ? (
                <span className="text-danger">Not saved. Try again.</span>
              ) : (
                "Not saved yet"
              )}
            </p>
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!dirty || saving}
              onClick={() =>
                workflow.update.mutate(input, {
                  onSuccess: () =>
                    setDraft((d) => (d.record === recordId ? { record: recordId, note: "" } : d)),
                })
              }
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </SheetFooter>
        )}
        {dialog}
      </SheetContent>
    </Sheet>
  );
}

function WorkflowForm<S extends string>({
  workflow: w,
  draft,
  onChange,
  disabled,
}: {
  workflow: RecordWorkflow<S>;
  draft: Draft<S>;
  onChange: (patch: Partial<Draft<S>>) => void;
  disabled: boolean;
}) {
  const memberName = useMemberName();
  const { data: members = [] } = useMembers();
  const status = draft.status ?? w.status;
  const assignee = draft.assignedTo === undefined ? w.assignedTo : draft.assignedTo;
  const place = "self-start lg:col-start-2 lg:row-span-2 lg:row-start-1";
  if (w.locked !== null)
    return (
      <section aria-label="Your team" className={cn("rounded-lg border p-4 text-sm", place)}>
        <h3 className="font-semibold">Your team</h3>
        <dl className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-1">
          <Fact label="Status">{w.labels[w.status]}</Fact>
          <Fact label="Assignee">{memberName(w.assignedTo) ?? "Unassigned"}</Fact>
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">{w.locked}</p>
      </section>
    );
  return (
    <section
      aria-label="Your team"
      className={cn("grid gap-3 rounded-lg border bg-surface-muted p-4", place)}
    >
      <div>
        <h3 className="text-sm font-semibold">Your team</h3>
        <p className="text-xs text-muted-foreground">
          Kept in CloudLedger. It changes nothing in {w.service}, and a sync never changes it.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
        <div>
          <Label htmlFor={`${w.id}-status`}>Status</Label>
          <Select
            value={status}
            onValueChange={(v) => onChange({ status: v as S })}
            disabled={disabled}
          >
            <SelectTrigger
              id={`${w.id}-status`}
              className="mt-1 w-full bg-background"
              aria-describedby={`${w.id}-status-meaning`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {w.statuses.map((s) => (
                <SelectItem key={s} value={s}>
                  {w.labels[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id={`${w.id}-status-meaning`} className="mt-1 text-xs text-muted-foreground">
            {w.meaning[status]}
          </p>
        </div>
        <div>
          <Label htmlFor={`${w.id}-assignee`}>Assignee</Label>
          <Select
            value={assignee ?? NOBODY}
            onValueChange={(v) => onChange({ assignedTo: v === NOBODY ? null : v })}
            disabled={disabled}
          >
            <SelectTrigger id={`${w.id}-assignee`} className="mt-1 w-full bg-background">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Unassigned</SelectItem>
              {members.map((m) => (
                <SelectItem key={m.userId} value={m.userId}>
                  {m.fullName ?? m.email}
                </SelectItem>
              ))}
              {assignee && !members.some((m) => m.userId === assignee) && (
                <SelectItem value={assignee}>{memberName(assignee) ?? "Former member"}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div>
        <Label htmlFor={`${w.id}-note`}>Note</Label>
        <Textarea
          id={`${w.id}-note`}
          className="mt-1 bg-background"
          rows={3}
          maxLength={2000}
          value={draft.note}
          disabled={disabled}
          onChange={(e) => onChange({ note: e.target.value })}
          placeholder={
            status === "accepted_risk" ? "Why the risk is accepted (recommended)" : "Optional"
          }
        />
      </div>
    </section>
  );
}

/** One label and its value. */
export function Fact({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

/** The few values that matter; the rest belongs to the technical details. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">{children}</dl>;
}

export function RecordSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-1 text-sm">{children}</div>
    </section>
  );
}

/** Where a record stands when it is not simply current: one short paragraph. */
export function RecordNotice({
  tone = "muted",
  children,
  testId,
}: {
  tone?: "muted" | "success" | "warning";
  children: ReactNode;
  testId?: string;
}) {
  return (
    <p
      data-testid={testId}
      className={cn(
        "rounded-md border px-3 py-2 text-sm",
        tone === "muted" && "bg-muted/40",
        tone === "success" && "border-success/40 bg-success-soft",
        tone === "warning" && "border-warning/40 bg-warning-soft",
      )}
    >
      {children}
    </p>
  );
}

/** Text that can be copied whole, in its own box. */
export function RawBlock({
  label,
  text,
  className = "max-h-72",
}: {
  label: string;
  text: string;
  className?: string;
}) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch {
      toast.error(`Could not copy: ${label}`, { description: "Select the text instead." });
    }
  };
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{label}</p>
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void copy()}>
          <Copy aria-hidden /> Copy
        </Button>
      </div>
      <CodeBlock label={label} className={cn("p-3", className)}>
        {text}
      </CodeBlock>
    </div>
  );
}

/** Identifiers and the stored record: there when they are needed, closed until then. */
export function TechnicalDetails({
  ids = [],
  children,
  raw,
  rawLabel = "Stored record (JSON)",
}: {
  /** What each ID is, and the ID; one without a value is left out. */
  ids?: readonly (readonly [label: string, id: string | null | undefined])[];
  /** Further `Fact`s. */
  children?: ReactNode;
  raw?: object | null;
  rawLabel?: string;
}) {
  return (
    <details className="group rounded-lg border text-sm">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 transition-transform group-open:rotate-90" />
        Technical details
      </summary>
      <div className="space-y-3 border-t px-3 py-3">
        <dl className="grid gap-3">
          {children}
          {ids.map(
            ([label, id]) =>
              id && (
                <Fact key={label} label={label}>
                  <CopyId full id={id} label={label} />
                </Fact>
              ),
          )}
        </dl>
        {raw && Object.keys(raw).length > 0 && (
          <RawBlock label={rawLabel} text={JSON.stringify(raw, null, 2)} />
        )}
      </div>
    </details>
  );
}

export function RecordHistory({
  query,
  statusLabel,
}: {
  query: Pick<UseQueryResult<HistoryEntry[]>, "data" | "error" | "refetch">;
  statusLabel: (status: string) => string;
}) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">History</h3>
      {query.data ? (
        <HistoryTimeline entries={query.data} statusLabel={statusLabel} />
      ) : query.error ? (
        <p role="alert" className="text-sm text-danger">
          The history could not be loaded.{" "}
          <button type="button" className="underline" onClick={() => void query.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <LoadingBlock rows={2} />
      )}
    </section>
  );
}
