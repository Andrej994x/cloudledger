"use client";

import { Check, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { TableScroll } from "@/components/ui/table";
import type { AccessHealth } from "@/lib/domain/access-health";
import { AZURE_ROLES } from "@/lib/domain/azure-roles";
import { cn } from "@/lib/utils";
import type { GraphWarning } from "@/server/graph-warnings";
import { AccessHealthView } from "./access-health";

/** Parts shared by the steps that connect Azure, Microsoft Graph, or both. */

/** The three permissions, what CloudLedger shows of each, and what each one opens in the tenant. */
export const GRAPH_PERMISSIONS = [
  {
    permission: "User.ReadBasic.All",
    shows: "Name, user principal name and email address of every user",
    opens: "The basic profile of every user: names, email address, photo and open extensions",
  },
  {
    permission: "Group.ReadBasic.All",
    shows: "Name, description, type, email address and direct members of every group",
    opens:
      "Basic properties and members of every group. No content, and no members of a group that hides them",
  },
  {
    permission: "Application.Read.All",
    shows:
      "App registrations and enterprise applications: owners, application permissions, federated credentials, and the names and dates of secrets and certificates",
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

/**
 * What has to be approved in Microsoft, in a few words. Where and how is in the guide. Neither
 * approval includes the other, and CloudLedger cannot give either.
 */
export function RequiredPermissions({
  azure = false,
  graph = false,
  children,
}: {
  azure?: boolean;
  graph?: boolean;
  /** The guide. */
  children?: ReactNode;
}) {
  const both = azure && graph;
  return (
    <section
      aria-label={
        both
          ? "Required permissions"
          : `Required permissions in ${azure ? "Azure" : "Microsoft Graph"}`
      }
      className="grid content-start gap-3 text-sm"
    >
      <h3 className="font-semibold">Required permissions</h3>
      {azure && (
        <Permission service={both && "Azure"} scope="Subscription-level access">
          <Badge variant="outline">{AZURE_ROLES.reader.role}</Badge>
        </Permission>
      )}
      {graph && (
        <Permission
          service={both && "Microsoft Graph"}
          scope="Admin consent required · Tenant-wide access"
        >
          {GRAPH_PERMISSIONS.map((p) => (
            <Badge key={p.permission} variant="outline" className="font-mono font-normal">
              {p.permission}
            </Badge>
          ))}
        </Permission>
      )}
      <p className="text-xs text-muted-foreground">
        Read-only. Never add {azure && "Contributor or Owner"}
        {azure && graph && ", or "}
        {graph && "ReadWrite permissions"}.
      </p>
      {children && <div>{children}</div>}
    </section>
  );
}

function Permission({
  service,
  scope,
  children,
}: {
  /** Named where there are two. */
  service: string | false;
  scope: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1">
      {service && <p className="text-xs font-medium text-muted-foreground">{service}</p>}
      <p className="flex flex-wrap gap-1">{children}</p>
      <p className="text-xs text-muted-foreground">{scope}</p>
    </div>
  );
}

const FLOW = [
  { id: "setup", label: "Setup" },
  { id: "auth", label: "Authentication" },
  { id: "review", label: "Review & Sync" },
] as const;
export type FlowStep = (typeof FLOW)[number]["id"];

/** Where the person is: a line per step, with its number or a check when it is done. */
export function FlowSteps({ current }: { current: FlowStep }) {
  const index = FLOW.findIndex((s) => s.id === current);
  return (
    <ol className="mb-6 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Progress">
      {FLOW.map((s, i) => (
        <li
          key={s.id}
          aria-current={s.id === current ? "step" : undefined}
          className={cn(
            "flex min-w-0 items-center gap-1.5 border-t-2 pt-2 text-xs max-[22rem]:gap-1 max-[22rem]:text-[0.6875rem]",
            i <= index ? "border-primary" : "border-border text-muted-foreground",
            s.id === current && "font-semibold",
          )}
        >
          {i < index ? (
            <Check aria-label="Done" className="size-3.5 shrink-0 text-primary" />
          ) : (
            <span className="tabular-nums">{i + 1}</span>
          )}
          <span className="min-w-0 wrap-anywhere">{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** What the check does before anything is synchronized (R11.3). */
export const AZURE_CHECK_TEXT =
  "reads the subscription list and sends small read requests to at most three subscriptions";
export const GRAPH_CHECK_TEXT = "sends one small read request per list";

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
    <div role="alert" className="grid gap-3">
      <p className="rounded-md border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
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
        "flex cursor-pointer items-start gap-3 rounded-lg border bg-card p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        checked ? "border-primary bg-primary/5" : "hover:border-primary/40",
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
        <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

/** A fact the person has to confirm, and under it what that means. */
export function ConfirmCheckbox({
  id,
  checked,
  onChange,
  error,
  children,
  note,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  error?: string;
  children: ReactNode;
  note: ReactNode;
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
          aria-describedby={error ? `${id}-error ${id}-note` : `${id}-note`}
        />
        <div className="grid gap-0.5">
          <label htmlFor={id} className="text-sm font-medium">
            {children}
          </label>
          <p id={`${id}-note`} className="text-xs text-muted-foreground">
            {note}
          </p>
        </div>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="pl-6 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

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
