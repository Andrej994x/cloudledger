"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  Check,
  ChevronsUpDown,
  FlaskConical,
  LogOut,
  Plus,
  RotateCcw,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { AppSkeleton, useHydrated } from "@/components/layout/app-skeleton";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LiveRepository } from "@/lib/data/live-repository";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";
import type { Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { initials } from "@/lib/domain/format";
import { ROLE_LABELS } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/client";
import { resetDemoWorkspace, signOut, switchOrganization } from "@/server/actions";

/**
 * Root of the authenticated product. The server layout resolves the workspace (session,
 * active organization, role); this component wires the browser Supabase client into a
 * LiveRepository and keeps the workspace fresh after settings changes.
 */
export function LiveRoot({
  initialWorkspace,
  children,
}: {
  initialWorkspace: Workspace;
  children: ReactNode;
}) {
  const orgId = initialWorkspace.organization.id;
  const userId = initialWorkspace.user.id;
  const { data: workspace = initialWorkspace } = useQuery({
    queryKey: ["live", orgId, "workspace"],
    queryFn: async () =>
      (await loadLiveWorkspace(createClient(), userId, orgId)) ?? initialWorkspace,
    initialData: initialWorkspace,
    staleTime: Infinity,
  });
  const repository = useMemo(
    () => new LiveRepository(createClient(), orgId, userId),
    [orgId, userId],
  );

  const hydrated = useHydrated();

  if (!hydrated)
    return <AppSkeleton banner={workspace.organization.isDemo} label="Loading workspace" />;

  return (
    <WorkspaceProvider workspace={workspace} repository={repository}>
      <ScopeProvider storageKey={`cloudledger.scope.${orgId}`}>
        <AppShell
          banner={
            workspace.organization.isDemo ? (
              <DemoWorkspaceBanner orgId={orgId} canReset={workspace.role === "owner"} />
            ) : null
          }
          orgSwitcher={<OrgSwitcher workspace={workspace} />}
          account={<AccountMenu workspace={workspace} />}
        >
          {children}
        </AppShell>
      </ScopeProvider>
    </WorkspaceProvider>
  );
}

function OrgSwitcher({ workspace }: { workspace: Workspace }) {
  const [pending, start] = useTransition();
  const current = workspace.organization;
  const choose = (id: string) =>
    start(async () => {
      const res = await switchOrganization(id);
      if (res?.error) toast.error(res.error);
    });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="max-w-56 min-w-0 shrink justify-between gap-2"
          disabled={pending}
        >
          {/* Named by its content so the visible name is part of the accessible name (F-16). */}
          <Building2 aria-hidden className="hidden text-muted-foreground sm:block" />
          <span className="sr-only">Organization: </span>
          <span className="truncate">{current.name}</span>
          <span className="sr-only">. Switch organization</span>
          <ChevronsUpDown aria-hidden className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
        {workspace.memberships.map((m) => (
          <DropdownMenuItem
            key={m.organizationId}
            onSelect={() => m.organizationId !== current.id && choose(m.organizationId)}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{m.name}</span>
              <span className="text-xs text-muted-foreground">
                {ROLE_LABELS[m.role]}
                {m.isDemo && " · demo"}
              </span>
            </span>
            {m.organizationId === current.id && <Check aria-hidden />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/onboarding">
            <Plus aria-hidden /> New organization or demo
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountMenu({ workspace }: { workspace: Workspace }) {
  const { user, role } = workspace;
  const name = user.fullName ?? user.email;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full">
          {/* The name starts with the visible initials, so a speech user can say what they see,
              and then says what the button opens (label in name, F-16). */}
          <span className="grid size-8 place-items-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
            {initials(name)}
          </span>
          <span className="sr-only">: account menu for {name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate font-medium">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
          <Badge variant="outline" className="mt-1.5">
            {ROLE_LABELS[role]}
          </Badge>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/app/settings?tab=profile">
            <Settings aria-hidden /> Profile &amp; settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut aria-hidden /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DemoWorkspaceBanner({ orgId, canReset }: { orgId: string; canReset: boolean }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const reset = () =>
    start(async () => {
      const res = await resetDemoWorkspace(orgId);
      if (res?.error) toast.error(res.error);
    });
  return (
    <div
      role="region"
      aria-label="Demo workspace"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/30 bg-warning-soft px-3 py-2 text-sm sm:px-5"
    >
      <p className="flex items-center gap-2 font-medium text-warning">
        <FlaskConical aria-hidden className="size-4" /> Demo workspace — synthetic data
      </p>
      <p className="hidden text-muted-foreground lg:block">
        Yours to explore and change. It is never connected to a cloud account.
      </p>
      {canReset && (
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto"
          disabled={pending}
          onClick={() => setOpen(true)}
        >
          <RotateCcw aria-hidden /> {pending ? "Resetting…" : "Reset workspace"}
        </Button>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset the demo workspace?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything in this demo workspace is deleted and rebuilt from the synthetic estate
              with current dates. Your real organizations are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={reset}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
