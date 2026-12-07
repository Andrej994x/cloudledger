"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { Suspense, useState, type ReactNode } from "react";
import { Logo } from "@/components/shared/logo";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useHref } from "@/lib/data/workspace-context";
import { ClientSwitcher } from "./client-switcher";
import { CommandPalette } from "./command-palette";
import { NotificationsBell } from "./notifications-bell";
import { ScopeGuard, ScopeRefiner } from "./scope-refiner";
import { Sidebar, SidebarNav } from "./sidebar";
import { ThemeToggle } from "./theme-toggle";

/**
 * Application chrome shared by the authenticated product (`/app`) and the public demo
 * (`/demo`). Mode-specific pieces (demo banner, organization switcher, account menu) are
 * passed in as slots.
 */
export function AppShell({
  banner,
  orgSwitcher,
  account,
  children,
}: {
  banner?: ReactNode;
  orgSwitcher?: ReactNode;
  account: ReactNode;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const href = useHref();

  return (
    <div className="flex min-h-dvh flex-col">
      <ScopeGuard />
      <a
        href="#main"
        className="sr-only z-[60] rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      {banner && <div className="print:hidden">{banner}</div>}
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur sm:px-5 print:!hidden">
            <Button
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
            >
              <Menu aria-hidden />
            </Button>
            <Link href={href("")} className="mr-1 lg:hidden" aria-label="Dashboard">
              <Logo className="[&>span:last-child]:hidden sm:[&>span:last-child]:inline" />
            </Link>
            {orgSwitcher}
            <ClientSwitcher className="hidden sm:inline-flex" />
            <ScopeRefiner className="hidden sm:inline-flex" />
            <div className="ml-auto flex flex-1 items-center justify-end gap-1.5 sm:gap-2">
              <div className="flex justify-end lg:max-w-xs lg:flex-1">
                <CommandPalette />
              </div>
              <NotificationsBell />
              <ThemeToggle />
              {account}
            </div>
          </header>
          <div className="border-b px-3 py-2 sm:hidden print:hidden">
            <div className="flex gap-2">
              <ClientSwitcher className="max-w-none min-w-0 flex-1" />
              <ScopeRefiner className="shrink-0" />
            </div>
          </div>
          <main
            id="main"
            className="mx-auto w-full max-w-[1400px] flex-1 px-3 py-5 sm:px-6 sm:py-6 print:max-w-none print:p-0"
          >
            <Suspense>{children}</Suspense>
          </main>
        </div>
      </div>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent
          side="left"
          className="w-72 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground"
        >
          <SheetTitle className="flex h-14 items-center border-b border-sidebar-border px-5">
            <Logo />
          </SheetTitle>
          <SheetDescription className="sr-only">Main navigation</SheetDescription>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <SidebarNav onNavigate={() => setMobileOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
