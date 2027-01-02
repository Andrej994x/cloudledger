"use client";

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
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
import { usePathname } from "next/navigation";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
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
import { compareAccess } from "@/lib/data/access";
import { askOtherTabs, onAskedByOtherTab } from "@/lib/data/access-channel";
import { leasedRepository, type Lease } from "@/lib/data/leased-repository";
import { LiveRepository } from "@/lib/data/live-repository";
import type { LiveWorkspace } from "@/lib/data/live-workspace";
import type { Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { ROLE_LABELS } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/client";
import { UserAvatar } from "@/features/account/user-avatar";
import { resetDemoWorkspace, signOut, switchOrganization } from "@/server/actions";
import { AccessLostNotice, rememberLostOrganization } from "./access-lost-notice";
import { AccessVeil } from "./access-veil";
import {
  accessQuery,
  dropLoadedData,
  leaveOrganization,
  takesAway,
  type AccessCheck,
  type AccessQuery,
} from "./live-access";

interface LiveRootProps {
  initialWorkspace: LiveWorkspace;
  children: ReactNode;
}

/**
 * Root of the authenticated product. The server layout resolves the workspace (session,
 * active organization, role); this component wires the browser Supabase client into a
 * LiveRepository. Another person or organization starts from nothing.
 */
export function LiveRoot(props: LiveRootProps) {
  const { user, organization } = props.initialWorkspace;
  const session = `${user.id}:${organization.id}`;
  const qc = useQueryClient();
  const before = useRef(session);
  useEffect(() => {
    if (before.current === session) return;
    before.current = session;
    // What the new page reads already is in use; everything else belongs to the one before.
    qc.removeQueries({ type: "inactive" });
    qc.getMutationCache().clear();
    toast.dismiss();
  }, [session, qc]);
  return <LiveSession key={session} {...props} />;
}

/** At most one extra check in this time, however many requests fail. */
const MIN_CHECK_GAP_MS = 5_000;

/** The answer without its time, so a check that changes nothing draws nothing again. */
const withoutTime = (check: AccessCheck) =>
  check.state === "member" ? { state: check.state, workspace: check.workspace } : check;

/**
 * One member in one organization. The one place where an open page reacts to access that was
 * changed or taken away (CX-J-01): every module, dialog and report is drawn inside it and reads
 * through its repository.
 *
 * - Less access: everything on the page is removed, all loaded data is dropped, requests still
 *   running get no answer, and the page is drawn again with the current access.
 * - More access: the page stays, with what was typed, and its data is read again.
 * - No access: all loaded data is dropped and the browser leaves the page.
 */
function LiveSession({ initialWorkspace, children }: LiveRootProps) {
  const orgId = initialWorkspace.organization.id;
  const userId = initialWorkspace.user.id;
  const isDemo = initialWorkspace.organization.isDemo;
  const scopeKey = `cloudledger.scope.${orgId}.${userId}`;
  const qc = useQueryClient();
  const hydrated = useHydrated();

  const [query] = useState(() => accessQuery(initialWorkspace));
  const { data: check, refetch } = useQuery({ ...query, select: withoutTime });
  /** The access the page is drawn with; `round` counts how often it was started again. */
  const [drawn, setDrawn] = useState({ workspace: initialWorkspace, round: 0 });
  const current = check.state === "member" ? check.workspace : null;
  const change = current ? compareAccess(drawn.workspace, current) : "less";

  const askAgain = useCheckSoon(query.queryKey, refetch);
  const { repository, lease } = useMemo(() => {
    const lease: Lease = { ended: false };
    const live = new LiveRepository(createClient(), orgId, userId);
    // `round`: a page that starts again gets a repository of its own.
    return { lease, repository: leasedRepository(live, lease, askAgain), round: drawn.round };
  }, [orgId, userId, drawn.round, askAgain]);
  useEffect(
    () => holdLease(lease, qc, query.queryKey, drawn.workspace),
    [lease, qc, query, drawn.workspace],
  );

  useEffect(() => onAskedByOtherTab(() => void refetch()), [refetch]);

  const pathname = usePathname();
  const asked = useRef(pathname);
  useEffect(() => {
    if (asked.current !== pathname) askAgain();
    asked.current = pathname;
  }, [pathname, askAgain]);

  useEffect(() => {
    if (change === "same") return;
    if (change === "more") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the access now drawn
      setDrawn((d) => ({ ...d, workspace: current! }));
      void qc.invalidateQueries({
        predicate: (q) => q.queryKey[1] === orgId && q.queryKey[2] !== "workspace",
      });
      return;
    }
    // The page itself is gone by now: it was drawn without its content before this runs.
    dropLoadedData(qc, query.queryKey);
    askOtherTabs();
    if (!current) return;
    setDrawn((d) => ({ workspace: current, round: d.round + 1 }));
    toast.info("Your access has changed", {
      description:
        "The page was opened again with your current role and clients. Anything you had not saved was discarded.",
      duration: 15_000,
    });
  }, [change, current, orgId, qc, query]);

  // Resetting a demo workspace replaces the organization; the reset itself opens the new one.
  const [resetting, setResetting] = useState(false);
  useEffect(() => {
    if (check.state === "member" || resetting) return;
    if (check.state === "left") {
      if (!isDemo) rememberLostOrganization(orgId);
      forgetScope(scopeKey);
    }
    leaveOrganization(check.state);
  }, [check.state, resetting, isDemo, orgId, scopeKey]);

  const skeleton = !hydrated || change === "less";
  const workspace = current ?? drawn.workspace;
  return (
    <>
      {skeleton ? (
        <AppSkeleton banner={isDemo} label="Loading workspace" />
      ) : (
        <Fragment key={drawn.round}>
          <WorkspaceProvider workspace={workspace} repository={repository}>
            <ScopeProvider storageKey={scopeKey} validClientIds={workspace.clientIds ?? undefined}>
              <AppShell
                banner={
                  isDemo ? (
                    <DemoWorkspaceBanner
                      orgId={orgId}
                      canReset={workspace.role === "owner"}
                      onResetting={setResetting}
                    />
                  ) : null
                }
                orgSwitcher={<OrgSwitcher workspace={workspace} />}
                account={<AccountMenu workspace={workspace} />}
              >
                {children}
              </AppShell>
            </ScopeProvider>
          </WorkspaceProvider>
          <AccessLostNotice organizationId={orgId} />
        </Fragment>
      )}
      <AccessVeil query={query} drawn={drawn.workspace} />
    </>
  );
}

/**
 * The lease lasts until the returned function is called, or until an answer takes something away:
 * from that moment, before anything is drawn again, no request gets its data any more.
 */
function holdLease(
  lease: Lease,
  qc: QueryClient,
  queryKey: AccessQuery["queryKey"],
  drawn: LiveWorkspace,
): () => void {
  lease.ended = false;
  const unsubscribe = qc.getQueryCache().subscribe(() => {
    if (takesAway(drawn, qc.getQueryData<AccessCheck>(queryKey))) lease.ended = true;
  });
  return () => {
    unsubscribe();
    lease.ended = true;
  };
}

function forgetScope(storageKey: string) {
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // storage unavailable
  }
}

/**
 * Asks at once, or when the last extra check is long enough ago. A check that is under way is not
 * broken off: on a slow connection with many failed requests none would ever get its answer.
 */
function useCheckSoon(queryKey: AccessQuery["queryKey"], refetch: () => unknown): () => void {
  const qc = useQueryClient();
  const timer = useRef<number | undefined>(undefined);
  const last = useRef(0);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  return useCallback(() => {
    if (timer.current !== undefined) return;
    const ask = () => {
      if (qc.isFetching({ queryKey, exact: true })) {
        timer.current = window.setTimeout(ask, 1_000);
        return;
      }
      timer.current = undefined;
      last.current = Date.now();
      void refetch();
    };
    const wait = Math.max(0, last.current + MIN_CHECK_GAP_MS - Date.now());
    timer.current = window.setTimeout(ask, wait);
  }, [qc, queryKey, refetch]);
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
          <span className="truncate" title={current.name}>
            {current.name}
          </span>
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
              <span className="block wrap-anywhere">{m.name}</span>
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
          {/* The name starts with the visible initials (or picture), so a speech user can say
              what they see, and then says what the button opens (label in name, F-16). */}
          <UserAvatar name={name} path={user.avatarPath} decorative={false} />
          <span className="sr-only">: account menu for {name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block font-medium wrap-anywhere">{name}</span>
          <span className="block text-xs wrap-anywhere text-muted-foreground">{user.email}</span>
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

function DemoWorkspaceBanner({
  orgId,
  canReset,
  onResetting,
}: {
  orgId: string;
  canReset: boolean;
  onResetting: (resetting: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const reset = () => {
    onResetting(true);
    start(async () => {
      const res = await resetDemoWorkspace(orgId);
      if (!res?.error) return;
      toast.error(res.error);
      onResetting(false);
    });
  };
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
