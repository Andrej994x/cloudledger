"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Copy, MoreHorizontal, UserPlus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { LoadingBlock, ErrorState } from "@/components/shared/states";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SecuritySettings } from "@/features/mfa/security-settings";
import { AccountSettings } from "@/features/account/account-settings";
import { AppearanceCard } from "@/features/account/appearance-card";
import {
  useClients,
  useMembers,
  useRepoMutation,
  useRepoQuery,
  useClientName,
} from "@/lib/data/hooks";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { DEFAULT_CREDENTIAL_ALERT_DAYS } from "@/lib/domain/directory";
import { DEFAULT_IDENTITY_HISTORY_DAYS } from "@/lib/domain/directory-changes";
import { formatDate } from "@/lib/domain/format";
import type { Member, OrganizationType } from "@/lib/domain/types";
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES, type Role } from "@/lib/permissions";
import {
  dataSettingsSchema,
  inviteFormSchema,
  organizationFormSchema,
  profileFormSchema,
  type DataSettingsInput,
  type DataSettingsValues,
  type InviteFormValues,
  type OrganizationFormInput,
  type OrganizationFormValues,
  type ProfileFormInput,
  type ProfileFormValues,
} from "@/lib/validation/settings";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { usePagedItems } from "@/lib/use-page";
import { PagedResults } from "@/components/shared/pagination";

const ORG_TYPES: Record<OrganizationType, string> = {
  msp: "Managed service provider",
  consulting: "Consulting firm",
  internal_it: "Internal IT team",
  other: "Other",
};

const TABS = ["organization", "members", "data", "profile", "security"] as const;

export function SettingsPage() {
  const [tab, setTab] = useQueryParam("tab");
  const current = TABS.includes(tab as (typeof TABS)[number]) ? tab! : "organization";
  const { mode } = useWorkspace();
  return (
    <>
      <PageHeader scoped={false} title="Settings" />
      <Tabs value={current} onValueChange={(v) => setTab(v === "organization" ? null : v)}>
        <TabsList>
          <TabsTrigger value="organization">Organization</TabsTrigger>
          <TabsTrigger value="members">Members &amp; access</TabsTrigger>
          <TabsTrigger value="data">Sync &amp; retention</TabsTrigger>
          <TabsTrigger value="profile">Account</TabsTrigger>
          {mode === "live" && <TabsTrigger value="security">Security</TabsTrigger>}
        </TabsList>
        <TabsContent value="organization" className="mt-4">
          <OrganizationCard />
        </TabsContent>
        <TabsContent value="members" className="mt-4">
          <MembersCard />
        </TabsContent>
        <TabsContent value="data" className="mt-4">
          <DataCard />
        </TabsContent>
        <TabsContent value="profile" className="mt-4">
          {mode === "live" ? <AccountSettings /> : <ProfileCard />}
        </TabsContent>
        {mode === "live" && (
          <TabsContent value="security" className="mt-4">
            <SecuritySettings />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

function ReadOnlyNote() {
  return (
    <p className="text-sm text-muted-foreground">
      You can view these settings. An owner or administrator can change them.
    </p>
  );
}

function OrganizationCard() {
  const { organization } = useWorkspace();
  const can = useCan();
  const editable = can("org.manage");
  const form = useForm<OrganizationFormInput, unknown, OrganizationFormValues>({
    resolver: zodResolver(organizationFormSchema),
    defaultValues: {
      name: organization.name,
      type: organization.type,
      defaultCurrency: organization.defaultCurrency,
      timezone: organization.timezone,
    },
  });
  const save = useRepoMutation((r, v: OrganizationFormValues) => r.updateOrganization(v), {
    success: "Organization updated",
    invalidate: ["workspace"],
    onSuccess: (_, v) => form.reset(v),
  });
  const err = form.formState.errors;
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <div>
          <CardTitle>Organization</CardTitle>
          <CardDescription>
            {organization.isDemo
              ? "This is a demo workspace with synthetic data."
              : "Shown on reports and in invitations."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <fieldset disabled={!editable} className="grid gap-4">
            <FormField label="Name" htmlFor="o-name" error={err.name?.message}>
              <Input id="o-name" {...form.register("name")} aria-invalid={!!err.name} />
            </FormField>
            <FormField label="Type" htmlFor="o-type">
              <Controller
                control={form.control}
                name="type"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={!editable}>
                    <SelectTrigger id="o-type" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(ORG_TYPES).map(([v, l]) => (
                        <SelectItem key={v} value={v}>
                          {l}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-[8rem_minmax(0,1fr)]">
              <FormField
                label="Default currency"
                htmlFor="o-currency"
                error={err.defaultCurrency?.message}
              >
                <Input id="o-currency" maxLength={3} {...form.register("defaultCurrency")} />
              </FormField>
              <FormField
                label="Time zone"
                htmlFor="o-tz"
                error={err.timezone?.message}
                hint="IANA name, e.g. Europe/Berlin"
              >
                <Input id="o-tz" {...form.register("timezone")} />
              </FormField>
            </div>
          </fieldset>
          {editable ? (
            <div>
              <Button type="submit" disabled={save.isPending || !form.formState.isDirty}>
                {save.isPending ? "Saving…" : "Save changes"}
              </Button>
            </div>
          ) : (
            <ReadOnlyNote />
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function DataCard() {
  const { organization } = useWorkspace();
  const can = useCan();
  const editable = can("org.manage");
  const s = organization.settings;
  const form = useForm<DataSettingsInput, unknown, DataSettingsValues>({
    resolver: zodResolver(dataSettingsSchema),
    defaultValues: {
      syncIntervalHours: String(s.sync_interval_hours),
      staleAfterHours: String(s.stale_after_hours),
      credentialAlertDays: String(s.credential_alert_days ?? DEFAULT_CREDENTIAL_ALERT_DAYS),
      identityHistoryDays: String(s.identity_history_days ?? DEFAULT_IDENTITY_HISTORY_DAYS),
      metricsDays: String(s.retention_days.metrics),
      changesDays: String(s.retention_days.changes),
      syncEventsDays: String(s.retention_days.sync_events),
      notificationsDays: String(s.retention_days.notifications),
    },
  });
  const save = useRepoMutation(
    (r, v: DataSettingsValues) =>
      r.updateOrganization({
        settings: {
          ...s,
          sync_interval_hours: v.syncIntervalHours,
          stale_after_hours: v.staleAfterHours,
          // Stored once it differs from the default; a missing value means the default.
          ...(s.credential_alert_days !== undefined ||
          v.credentialAlertDays !== DEFAULT_CREDENTIAL_ALERT_DAYS
            ? { credential_alert_days: v.credentialAlertDays }
            : {}),
          ...(s.identity_history_days !== undefined ||
          v.identityHistoryDays !== DEFAULT_IDENTITY_HISTORY_DAYS
            ? { identity_history_days: v.identityHistoryDays }
            : {}),
          retention_days: {
            metrics: v.metricsDays,
            changes: v.changesDays,
            sync_events: v.syncEventsDays,
            notifications: v.notificationsDays,
          },
        },
      }),
    {
      success: "Settings saved",
      invalidate: ["workspace"],
      onSuccess: (_, v) =>
        form.reset({
          syncIntervalHours: String(v.syncIntervalHours),
          staleAfterHours: String(v.staleAfterHours),
          credentialAlertDays: String(v.credentialAlertDays),
          identityHistoryDays: String(v.identityHistoryDays),
          metricsDays: String(v.metricsDays),
          changesDays: String(v.changesDays),
          syncEventsDays: String(v.syncEventsDays),
          notificationsDays: String(v.notificationsDays),
        }),
    },
  );
  const err = form.formState.errors;
  const field = (name: keyof DataSettingsInput, label: string, hint: string) => (
    <FormField label={label} htmlFor={`d-${name}`} error={err[name]?.message} hint={hint}>
      <Input
        id={`d-${name}`}
        inputMode="numeric"
        {...form.register(name)}
        aria-invalid={!!err[name]}
        aria-describedby={`d-${name}-${err[name] ? "error" : "hint"}`}
      />
    </FormField>
  );
  const group = (id: string, title: string, about: string, children: ReactNode) => (
    <section aria-labelledby={`d-${id}`} className="grid gap-3 not-first:border-t not-first:pt-5">
      <div>
        <h3 id={`d-${id}`} className="text-sm font-semibold">
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">{about}</p>
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <div>
          <CardTitle>Synchronization &amp; retention</CardTitle>
          <CardDescription>For all clients of this organization.</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-4">
          <fieldset disabled={!editable} className="grid gap-6">
            {group(
              "sync",
              "Synchronization",
              "When data is read, and when it counts as old.",
              <>
                {field("syncIntervalHours", "Sync every (hours)", "1–168")}
                {field(
                  "staleAfterHours",
                  "Mark data stale after (hours)",
                  "Longer than the interval",
                )}
              </>,
            )}
            {group(
              "notices",
              "Notices",
              "For applications in Microsoft Entra.",
              field(
                "credentialAlertDays",
                "Announce expiring credentials (days before)",
                "8–180. Again at 7 days and on expiry",
              ),
            )}
            {group(
              "retention",
              "Data retention",
              "Older data is removed from CloudLedger, never from Microsoft. The audit log is kept separately.",
              <>
                {field("metricsDays", "Keep metrics (days)", "7–400")}
                {field(
                  "changesDays",
                  "Keep change history (days)",
                  "30–730. Also Azure change history, Backup jobs, and records and closed alerts Microsoft no longer returns",
                )}
                {field(
                  "identityHistoryDays",
                  "Keep changes in Microsoft Entra ID (days)",
                  "30–365. Who joined or left a group, new owners, permissions and credentials",
                )}
                {field("syncEventsDays", "Keep sync logs (days)", "7–365")}
                {field("notificationsDays", "Keep notifications (days)", "7–365")}
              </>,
            )}
          </fieldset>
          {editable ? (
            <div>
              <Button type="submit" disabled={save.isPending || !form.formState.isDirty}>
                {save.isPending ? "Saving…" : "Save changes"}
              </Button>
            </div>
          ) : (
            <ReadOnlyNote />
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function MembersCard() {
  const { user } = useWorkspace();
  const can = useCan();
  const manage = can("members.manage");
  const members = useMembers();
  const invitations = useRepoQuery(["invitations"], (r) => r.listInvitations(), {
    enabled: manage,
  });
  const clientName = useClientName();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const remove = useRepoMutation((r, id: string) => r.removeMember(id), {
    success: "Member removed",
    invalidate: ["members"],
    onSuccess: () => setRemoving(null),
  });
  const revoke = useRepoMutation((r, id: string) => r.revokeInvitation(id), {
    success: "Invitation revoked",
    invalidate: ["invitations"],
  });
  const pages = usePagedItems(members.data ?? [], "members");
  const pending = (invitations.data ?? []).filter(
    (i) => !i.acceptedAt && !i.revokedAt && i.expiresAt > new Date().toISOString(),
  );

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Members</CardTitle>
            <CardDescription>
              A role decides what a person can do; client access, which clients they see.
            </CardDescription>
          </div>
          {manage && (
            <Button size="sm" onClick={() => setInviting(true)}>
              <UserPlus aria-hidden /> Invite member
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {members.error ? (
            <ErrorState error={members.error} onRetry={() => void members.refetch()} />
          ) : members.isLoading ? (
            <LoadingBlock rows={4} />
          ) : (
            <PagedResults pagination={pages.pagination} label="Members">
              <ul className="divide-y">
                {pages.visible.map((m) => (
                  <li key={m.userId} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                    <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
                      <p className="font-medium">
                        {m.fullName ?? m.email}
                        {m.userId === user.id && (
                          <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">{m.email}</p>
                    </div>
                    <Badge variant="outline">{ROLE_LABELS[m.role]}</Badge>
                    <span className="text-xs wrap-anywhere text-muted-foreground md:w-48">
                      {m.clientAccess === "all"
                        ? "All clients"
                        : m.clientIds.map(clientName).join(", ") || "No clients"}
                    </span>
                    <span className="text-xs text-muted-foreground md:w-28">
                      Joined {formatDate(m.createdAt)}
                    </span>
                    {manage && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="max-md:ml-auto"
                            aria-label={`Actions for ${m.fullName ?? m.email}`}
                          >
                            <MoreHorizontal aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setEditing(m)}>
                            Change role or access
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-destructive"
                            onSelect={() => setRemoving(m)}
                          >
                            {m.userId === user.id ? "Leave organization" : "Remove"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </li>
                ))}
              </ul>
            </PagedResults>
          )}
        </CardContent>
      </Card>
      {manage && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Pending invitations</CardTitle>
              <CardDescription>Invitation links expire after 7 days and work once.</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {invitations.error ? (
              <ErrorState error={invitations.error} onRetry={() => void invitations.refetch()} />
            ) : invitations.isLoading ? (
              <LoadingBlock rows={2} />
            ) : pending.length === 0 ? (
              <p className="text-sm text-muted-foreground">No pending invitations.</p>
            ) : (
              <ul className="divide-y">
                {pending.map((i) => (
                  <li
                    key={i.id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm"
                  >
                    <span className="min-w-0 flex-1 basis-48 font-medium wrap-anywhere">
                      {i.email}
                    </span>
                    <Badge variant="outline">{ROLE_LABELS[i.role]}</Badge>
                    <span className="text-xs text-muted-foreground">
                      Expires {formatDate(i.expiresAt)}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(i.id)}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Roles</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
            {ROLES.map((r) => (
              <div key={r}>
                <dt className="font-medium">{ROLE_LABELS[r]}</dt>
                <dd className="text-muted-foreground">{ROLE_DESCRIPTIONS[r]}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {editing && <MemberDialog member={editing} onClose={() => setEditing(null)} />}
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {removing?.userId === user.id
                ? "Leave this organization?"
                : `Remove ${removing?.fullName ?? removing?.email}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Access ends immediately. Their past actions stay in the audit log. An organization
              must always keep at least one owner.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => removing && remove.mutate(removing.userId)}
            >
              {removing?.userId === user.id ? "Leave" : "Remove member"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function RoleSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Role;
  onChange: (r: Role) => void;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Role)}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ROLES.map((r) => (
          <SelectItem key={r} value={r}>
            {ROLE_LABELS[r]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ClientAccessFields({
  access,
  clientIds,
  onAccess,
  onClients,
  error,
}: {
  access: "all" | "restricted" | undefined;
  clientIds: string[];
  onAccess: (a: "all" | "restricted") => void;
  onClients: (ids: string[]) => void;
  error?: string;
}) {
  const listed = useClients();
  const clients = listed.data ?? [];
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-medium">Client access</legend>
      <Select value={access ?? ""} onValueChange={(v) => onAccess(v as "all" | "restricted")}>
        <SelectTrigger
          className="w-full"
          aria-label="Client access"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "client-access-error" : undefined}
        >
          <SelectValue placeholder="Choose which clients they can see" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All clients, including future ones</SelectItem>
          <SelectItem value="restricted">Only selected clients</SelectItem>
        </SelectContent>
      </Select>
      {access === "restricted" && (
        <div className="grid max-h-40 gap-0.5 overflow-y-auto rounded-md border p-2 pointer-coarse:max-h-52">
          {!listed.data && (
            <p role="status" className="text-sm text-muted-foreground">
              {listed.error ? "The clients could not be loaded. Close and try again." : "Loading…"}
            </p>
          )}
          {clients.map((c) => (
            <div key={c.id} className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-10">
              <Checkbox
                id={`ca-${c.id}`}
                checked={clientIds.includes(c.id)}
                onCheckedChange={(v) =>
                  onClients(v ? [...clientIds, c.id] : clientIds.filter((x) => x !== c.id))
                }
              />
              <Label htmlFor={`ca-${c.id}`} className="min-w-0 font-normal wrap-anywhere">
                {c.name}
              </Label>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p id="client-access-error" role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState<{ url: string; emailSent: boolean } | null>(null);
  const form = useForm<InviteFormValues>({
    resolver: zodResolver(inviteFormSchema),
    defaultValues: { email: "", role: "viewer", clientAccess: undefined, clientIds: [] },
  });
  const access = useWatch({ control: form.control, name: "clientAccess" });
  const invite = useRepoMutation((r, v: InviteFormValues) => r.createInvitation(v), {
    invalidate: ["invitations"],
    onSuccess: (res) => setLink({ url: res.inviteUrl, emailSent: res.emailSent }),
  });
  const err = form.formState.errors;
  const { guard, dialog } = useUnsavedGuard(form.formState.isDirty && !link);
  return (
    <Dialog open onOpenChange={(o) => !o && guard(onClose)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Invite a member</DialogTitle>
          <DialogDescription>
            They join with this role after signing in with the invited email address.
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <div className="grid gap-3 text-sm">
            <p>
              {link.emailSent
                ? "Invitation sent. You can also share this one-time link directly:"
                : "The invitation was created but the email could not be sent. Share this one-time link:"}
            </p>
            <div className="flex gap-2">
              <Input
                readOnly
                value={link.url}
                aria-label="Invitation link"
                className="font-mono text-xs"
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="Copy link"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(link.url)
                    .then(() => toast.success("Link copied"))
                }
              >
                <Copy aria-hidden />
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            <form
              id="invite-form"
              noValidate
              className="grid gap-4"
              onSubmit={form.handleSubmit((v) => invite.mutate(v))}
            >
              <FormField label="Email" htmlFor="i-email" error={err.email?.message}>
                <Input id="i-email" type="email" autoComplete="off" {...form.register("email")} />
              </FormField>
              <FormField label="Role" htmlFor="i-role">
                <Controller
                  control={form.control}
                  name="role"
                  render={({ field }) => (
                    <RoleSelect id="i-role" value={field.value} onChange={field.onChange} />
                  )}
                />
              </FormField>
              <Controller
                control={form.control}
                name="clientIds"
                render={({ field }) => (
                  <ClientAccessFields
                    access={access}
                    clientIds={field.value}
                    onAccess={(a) =>
                      form.setValue("clientAccess", a, {
                        shouldDirty: true,
                        shouldValidate: form.formState.isSubmitted,
                      })
                    }
                    onClients={field.onChange}
                    error={err.clientAccess?.message ?? err.clientIds?.message}
                  />
                )}
              />
            </form>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" form="invite-form" disabled={invite.isPending}>
                {invite.isPending ? "Sending…" : "Send invitation"}
              </Button>
            </DialogFooter>
          </>
        )}
        {dialog}
      </DialogContent>
    </Dialog>
  );
}

function MemberDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const [role, setRole] = useState<Role>(member.role);
  const [access, setAccess] = useState(member.clientAccess);
  const [clientIds, setClientIds] = useState<string[]>(member.clientIds);
  const save = useRepoMutation(
    (r, _: void) =>
      r.updateMember(member.userId, {
        role,
        clientAccess: access,
        clientIds: access === "restricted" ? clientIds : [],
      }),
    { success: "Member updated", invalidate: ["members"], onSuccess: onClose },
  );
  const { guard, dialog } = useUnsavedGuard(
    role !== member.role ||
      access !== member.clientAccess ||
      (access === "restricted" &&
        [...clientIds].sort().join() !== [...member.clientIds].sort().join()),
  );
  const invalid = access === "restricted" && clientIds.length === 0;
  return (
    <Dialog open onOpenChange={(o) => !o && guard(onClose)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{member.fullName ?? member.email}</DialogTitle>
          <DialogDescription>{ROLE_DESCRIPTIONS[role]}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <FormField label="Role" htmlFor="m-role">
            <RoleSelect id="m-role" value={role} onChange={setRole} />
          </FormField>
          <ClientAccessFields
            access={access}
            clientIds={clientIds}
            onAccess={setAccess}
            onClients={setClientIds}
            error={invalid ? "Choose at least one client" : undefined}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
        {dialog}
      </DialogContent>
    </Dialog>
  );
}

/** Demo workspace profile: the user is fictional and nothing reaches Supabase Auth. */
function ProfileCard() {
  const { user } = useWorkspace();
  const form = useForm<ProfileFormInput, unknown, ProfileFormValues>({
    resolver: zodResolver(profileFormSchema),
    defaultValues: { fullName: user.fullName ?? "" },
  });
  const save = useRepoMutation((r, v: ProfileFormValues) => r.updateProfile(v), {
    success: "Profile updated",
    invalidate: ["workspace", "members"],
    onSuccess: (_, v) => form.reset({ fullName: v.fullName ?? "" }),
  });
  return (
    <div className="grid max-w-2xl gap-6">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Profile</CardTitle>
            <CardDescription>The demo user is fictional.</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form
            noValidate
            className="grid gap-4"
            onSubmit={form.handleSubmit((v) => save.mutate(v))}
          >
            <FormField
              label="Full name"
              htmlFor="p-name"
              error={form.formState.errors.fullName?.message}
            >
              <Input id="p-name" autoComplete="name" {...form.register("fullName")} />
            </FormField>
            <FormField
              label="Email"
              htmlFor="p-email"
              hint="In your own workspace you can change your email, password and sign-in methods here."
            >
              <Input id="p-email" value={user.email} readOnly disabled />
            </FormField>
            <div>
              <Button type="submit" disabled={save.isPending || !form.formState.isDirty}>
                {save.isPending ? "Saving…" : "Save profile"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <AppearanceCard />
    </div>
  );
}
