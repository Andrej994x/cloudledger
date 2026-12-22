"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { Suspense, useState, type ReactNode } from "react";
import { Logo } from "@/components/shared/logo";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useHref } from "@/lib/data/workspace-context";
import { cn } from "@/lib/utils";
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
          {/* Without a box of its own, so that only the first row stays at the top: on a phone
              the scope controls form a second row that scrolls away with the page. */}
          <header className="contents print:!hidden">
            <div
              data-sticky-header
              className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur sm:px-5"
            >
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
                <Logo
                  className={cn(
                    "[&>span:last-child]:hidden",
                    !orgSwitcher && "sm:[&>span:last-child]:inline",
                  )}
                />
              </Link>
              <div className="hidden min-w-0 items-center gap-2 md:flex">
                {orgSwitcher}
                <ClientSwitcher className="min-w-24 shrink" />
                <ScopeRefiner className="min-w-20 shrink" />
              </div>
              <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5 sm:gap-2 xl:min-w-0 xl:flex-1 xl:shrink">
                <div className="flex justify-end xl:max-w-xs xl:min-w-40 xl:flex-1">
                  <CommandPalette />
                </div>
                <NotificationsBell />
                <ThemeToggle />
                {account}
              </div>
            </div>
            <div className="flex items-center gap-2 border-b px-3 py-2 sm:px-5 md:hidden">
              {orgSwitcher && (
                <div className="flex min-w-0 flex-1 [&>button]:w-full [&>button]:max-w-none">
                  {orgSwitcher}
                </div>
              )}
              <ClientSwitcher className="max-w-none min-w-0 flex-1" />
              <ScopeRefiner className="max-w-[40%] min-w-0" iconOnlyWhenNarrow={!!orgSwitcher} />
            </div>
          </header>
          <main
            id="main"
            className="mx-auto w-full max-w-[1400px] min-w-0 flex-1 px-3 py-5 sm:px-6 sm:py-6 min-[125rem]:max-w-[110rem] print:max-w-none print:p-0"
          >
            <Suspense>{children}</Suspense>
          </main>
        </div>
      </div>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent
          side="left"
          className="w-72 max-w-[85vw] border-sidebar-border bg-sidebar p-0 text-sidebar-foreground"
        >
          <SheetTitle className="flex h-14 items-center border-b border-sidebar-border px-5">
            <Logo />
          </SheetTitle>
          <SheetDescription className="sr-only">Main navigation</SheetDescription>
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-on-hover">
            <SidebarNav onNavigate={() => setMobileOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
