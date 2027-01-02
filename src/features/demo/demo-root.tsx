"use client";

import { useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { AppSkeleton } from "@/components/layout/app-skeleton";
import { Button } from "@/components/ui/button";
import { browserOverlayStore, DemoRepository, emptyOverlay } from "@/lib/data/demo-repository";
import type { Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset, type DemoDataset } from "@/lib/demo";
import { initials } from "@/lib/domain/format";
import { PERMISSIONS } from "@/lib/permissions";
import { DemoBanner } from "./demo-banner";
import { DemoTour, TOUR_STORAGE_KEY } from "./demo-tour";

/**
 * Root of the public demo. The synthetic dataset is generated in the visitor's browser and
 * read through DemoRepository: no Supabase client, no API route, no server data. It only
 * renders after mount so SSR never sees localStorage and dates follow the visitor's clock.
 */
export function DemoRoot({ children }: { children: ReactNode }) {
  const [data, setData] = useState<DemoDataset | null>(null);
  const [generation, setGeneration] = useState(0);
  const [tourOpen, setTourOpen] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    // Defer generation to after first paint so the skeleton shows immediately.
    const id = window.setTimeout(() => {
      setData(generateDemoDataset(new Date()));
      try {
        if (!window.localStorage.getItem(TOUR_STORAGE_KEY)) setTourOpen(true);
      } catch {
        // storage unavailable: skip auto tour
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const repository = useMemo(
    () => (data ? new DemoRepository(data, browserOverlayStore) : null),
    // `generation` re-creates the repository after a reset so it re-reads the overlay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, generation],
  );

  const workspace = useMemo<Workspace | null>(() => {
    if (!data) return null;
    const me = data.members.find((m) => m.userId === data.currentUserId)!;
    return {
      mode: "demo",
      basePath: "/demo",
      organization: data.organization,
      user: { id: me.userId, email: me.email, fullName: me.fullName },
      role: "owner",
      permissions: PERMISSIONS,
      clientAccess: "all",
      memberships: [],
    };
  }, [data]);

  if (!data || !repository || !workspace) return <AppSkeleton banner label="Loading demo" />;

  const reset = () => {
    browserOverlayStore.save(emptyOverlay());
    queryClient.clear();
    setGeneration((g) => g + 1);
  };

  return (
    <WorkspaceProvider workspace={workspace} repository={repository}>
      <ScopeProvider
        storageKey="cloudledger.demo.scope"
        validClientIds={data.clients.map((c) => c.id)}
      >
        <AppShell
          banner={<DemoBanner onReset={reset} onTour={() => setTourOpen(true)} />}
          account={<DemoAccount name={workspace.user.fullName ?? "Demo User"} />}
        >
          {children}
        </AppShell>
        <DemoTour open={tourOpen} onClose={() => setTourOpen(false)} />
      </ScopeProvider>
    </WorkspaceProvider>
  );
}

function DemoAccount({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2">
      <Button asChild size="sm" className="hidden xl:inline-flex">
        <Link href="/signup">
          <UserPlus aria-hidden /> Sign up free
        </Link>
      </Button>
      <span
        title={`${name} (demo user)`}
        className="grid size-8 place-items-center rounded-full bg-primary/15 text-xs font-semibold text-primary"
      >
        {initials(name)}
        <span className="sr-only">Signed in as {name}, demo user</span>
      </span>
    </div>
  );
}
