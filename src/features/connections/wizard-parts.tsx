"use client";

import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { FormField } from "@/components/shared/form-field";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableScroll } from "@/components/ui/table";
import { useClients } from "@/lib/data/hooks";
import type { AccessHealth } from "@/lib/domain/access-health";
import type { Client } from "@/lib/domain/types";
import { cn } from "@/lib/utils";
import type { GraphWarning } from "@/server/graph-warnings";
import { AccessHealthView } from "./access-health";
import { connectPath, type See } from "./connect-path";

/** Parts shared by the wizards that connect Azure, Microsoft Graph, or both. */

/** The three permissions of Graph Core and what each one opens in the tenant (plan 4.1). */
export const GRAPH_PERMISSIONS = [
  {
    permission: "User.ReadBasic.All",
    shows: "Name, user principal name and email address of every user",
    opens: "The basic profile of every user in the tenant, with email address and photo",
  },
  {
    permission: "Group.ReadBasic.All",
    shows: "Name, description, type and email address of every group",
    opens: "Basic properties of every group. No members and no content",
  },
  {
    permission: "Application.Read.All",
    shows:
      "App registrations and enterprise applications, with the names and dates of their secrets and certificates",
    opens: "Every application in the tenant with all its properties. Never a secret value",
  },
] as const;

/** `User.ReadBasic.All, Group.ReadBasic.All and Application.Read.All`. */
export function GraphPermissionNames() {
  return GRAPH_PERMISSIONS.map((p, i) => (
    <span key={p.permission}>
      {i > 0 && (i === GRAPH_PERMISSIONS.length - 1 ? " and " : ", ")}
      <code>{p.permission}</code>
    </span>
  ));
}

export function PermissionTable() {
  return (
    <TableScroll>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Microsoft Graph application permissions</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-4 font-medium">Permission</th>
            <th className="py-1 pr-4 font-medium">CloudLedger shows</th>
            <th className="py-1 font-medium">The permission opens</th>
          </tr>
        </thead>
        <tbody>
          {GRAPH_PERMISSIONS.map((p) => (
            <tr key={p.permission} className="border-t align-top">
              <td className="py-2 pr-4 font-mono text-xs">{p.permission}</td>
              <td className="min-w-48 py-2 pr-4">{p.shows}</td>
              <td className="min-w-48 py-2 text-muted-foreground">{p.opens}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

/** Said before anybody connects Microsoft Graph, whichever application is used. */
export function WholeTenantNote() {
  return (
    <div className="rounded-md border border-warning/40 bg-warning-soft p-3">
      <p className="font-medium">This covers the whole tenant</p>
      <p className="text-muted-foreground">
        Microsoft does not divide the directory by subscription. If the tenant belongs to several
        clients, everyone who may see this client in CloudLedger will see the people, groups and
        applications of all of them.
      </p>
    </div>
  );
}

export function WizardSteps<T extends string>({
  steps,
  current,
}: {
  steps: readonly { id: T; label: string }[];
  current: T;
}) {
  const index = steps.findIndex((s) => s.id === current);
  return (
    <ol className="mb-6 flex flex-wrap gap-2" aria-label="Progress">
      {steps.map((s, i) => (
        <li
          key={s.id}
          aria-current={s.id === current ? "step" : undefined}
          className={cn(
            "flex items-center gap-2 rounded-full border px-3 py-1 text-xs",
            i < index && "border-success/40 text-success",
            s.id === current && "border-primary bg-primary/5 font-medium text-primary",
            i > index && "text-muted-foreground",
          )}
        >
          <span className="tabular-nums">{i + 1}</span> {s.label}
        </li>
      ))}
    </ol>
  );
}

/** The first page, done by the time a wizard with a chosen client opens. */
/** What the permission check of Azure reads, before a choice of subscriptions exists (R11.3). */
export const AZURE_CHECK_TEXT =
  "To check the permissions, CloudLedger lists the subscriptions and sends small read requests to at most three of them. It stores the list and whether each source is allowed, nothing else of the answers.";

export const START_STEP = { id: "start", label: "Client and services" } as const;

/** Why the last attempt did not connect; with the answer of each service when a check failed. */
export type ServiceHealth = { azure?: AccessHealth; graph?: AccessHealth };
export function WizardError({
  children,
  health,
}: {
  children: ReactNode;
  health?: ServiceHealth | null;
}) {
  if (!children) return null;
  return (
    <div role="alert" className="mb-4 grid max-w-2xl gap-3">
      <p className="rounded-md border border-danger/30 bg-danger/5 p-3 text-sm text-danger">
        {children}
      </p>
      {health?.azure && <AccessHealthView service="Azure" health={health.azure} />}
      {health?.graph && <AccessHealthView service="Microsoft Graph" health={health.graph} />}
    </div>
  );
}

/** One of several ways. The radio button is visible, so the choice is not shown by color alone. */
export function OptionCard({
  name,
  checked,
  onSelect,
  disabled,
  icon: Icon,
  title,
  description,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  disabled?: boolean;
  icon: LucideIcon;
  title: string;
  description: ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        checked && "border-primary bg-primary/5",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      <input
        type="radio"
        name={name}
        className="mt-0.5 size-4 shrink-0 cursor-[inherit] accent-primary outline-none"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="block text-sm font-medium wrap-anywhere">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

export function ClientField({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (id: string) => void;
  error?: string;
}) {
  const clients = useClients();
  if (clients.isLoading) return <LoadingBlock rows={1} />;
  // Not "create a client": the list is unknown, not empty.
  if (clients.error && !clients.data)
    return <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />;
  if (!clients.data?.length)
    return (
      <p className="text-sm text-muted-foreground">
        Create a client first on the{" "}
        <Link className="underline" href="/app/clients">
          Clients
        </Link>{" "}
        page.
      </p>
    );
  return (
    <FormField label="Client" htmlFor={id} error={error}>
      {/* A value the reader does not see is shown as no choice, not as an empty field. */}
      <Select
        value={clients.data.some((c) => c.id === value) ? value : ""}
        onValueChange={onChange}
      >
        <SelectTrigger id={id} className="w-full" aria-invalid={!!error}>
          <SelectValue placeholder="Choose a client" />
        </SelectTrigger>
        <SelectContent>
          {clients.data.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

/**
 * The client that was chosen at the start: shown in every step and changed only there, so a
 * tenant or a secret entered for one client is never carried to another.
 */
export function ChosenClient({ client, see }: { client: Pick<Client, "id" | "name">; see: See }) {
  return (
    <p className="mb-4 text-sm" data-testid="chosen-client">
      <span className="text-muted-foreground">Client:</span>{" "}
      <strong className="wrap-anywhere">{client.name}</strong>{" "}
      <Link
        href={`/app${connectPath({ client: client.id, see })}`}
        className="ml-1 text-primary hover:underline"
      >
        Change
      </Link>
    </p>
  );
}

/** A client named in the address, once it is known that the reader sees it. */
export function useChosenClient(id: string | undefined): Client | null {
  const clients = useClients();
  return clients.data?.find((c) => c.id === id) ?? null;
}

/** A fact the person has to confirm. */
export function ConfirmCheckbox({
  id,
  checked,
  onChange,
  error,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <div className="flex items-start gap-2 pointer-coarse:min-h-10">
        <Checkbox
          id={id}
          className="mt-0.5"
          checked={checked}
          onCheckedChange={(v) => onChange(v === true)}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <label htmlFor={id} className="text-sm">
          {children}
        </label>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** What was entered or chosen, shown once more before it is used. */
export function ReviewRows({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-3 rounded-md border p-3 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-medium wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
export const Mono = ({ children }: { children: ReactNode }) => (
  <span className="font-mono text-xs break-all">{children}</span>
);

export function WarningList({ warnings }: { warnings: readonly GraphWarning[] }) {
  return (
    <ul className="grid gap-3">
      {warnings.map((w) => (
        <li key={w.code} className="rounded-md border border-warning/40 bg-warning-soft p-3">
          {w.text}
        </li>
      ))}
    </ul>
  );
}
