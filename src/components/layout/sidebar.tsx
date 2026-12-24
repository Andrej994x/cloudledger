"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/shared/logo";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { cn } from "@/lib/utils";
import { NAV_GROUPS } from "./nav-config";

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const href = useHref();
  const can = useCan();
  const { basePath } = useWorkspace();

  return (
    <nav aria-label="Main" className="flex flex-col gap-5 px-3 py-4">
      {NAV_GROUPS.map((group) => {
        const items = group.items.filter((i) => !i.permission || can(i.permission));
        if (items.length === 0) return null;
        return (
          <div key={group.label}>
            <p className="mb-1.5 px-2 text-[11px] font-semibold tracking-wider text-sidebar-muted uppercase">
              {group.label}
            </p>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const target = href(item.path);
                const active =
                  item.path === ""
                    ? pathname === basePath
                    : pathname === target || pathname.startsWith(`${target}/`);
                const Icon = item.icon;
                return (
                  <li key={item.path}>
                    <Link
                      href={target}
                      onClick={onNavigate}
                      data-tour={item.tour}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors pointer-coarse:py-2.5",
                        "focus-visible:ring-2 focus-visible:ring-sidebar-primary focus-visible:outline-none",
                        active
                          ? "bg-sidebar-accent font-medium text-sidebar-foreground"
                          : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                      )}
                    >
                      <Icon
                        aria-hidden
                        className={cn("size-4", active ? "text-sidebar-primary" : "opacity-80")}
                      />
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

export function Sidebar() {
  const href = useHref();
  return (
    <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:flex print:!hidden">
      <div className="flex h-14 items-center border-b border-sidebar-border px-5">
        <Link href={href("")} aria-label="CloudLedger dashboard">
          <Logo />
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-on-hover">
        <SidebarNav />
      </div>
    </aside>
  );
}
