"use client";

import { useSyncExternalStore } from "react";
import { Logo } from "@/components/shared/logo";
import { Skeleton } from "@/components/ui/skeleton";

const noopSubscribe = () => () => {};

/**
 * True only after hydration. The workspace UI is rendered client-side: its data comes from
 * client queries that may already be cached by the time a deferred Suspense boundary
 * hydrates, which would otherwise make server and client markup differ.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

/** Static placeholder of the application chrome shown before the workspace renders. */
export function AppSkeleton({ banner, label }: { banner?: boolean; label: string }) {
  return (
    <div className="flex min-h-dvh flex-col" aria-busy="true" aria-label={label}>
      {banner && <div className="h-10 border-b bg-warning-soft" />}
      <div className="flex flex-1">
        <div className="hidden w-60 border-r bg-sidebar p-5 lg:block">
          <Logo className="text-sidebar-foreground" />
        </div>
        <div className="flex-1 space-y-4 p-6">
          <Skeleton className="h-8 w-64" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
          <Skeleton className="h-72" />
        </div>
      </div>
    </div>
  );
}
