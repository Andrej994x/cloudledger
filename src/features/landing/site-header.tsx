"use client";

import { ArrowRight, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Logo } from "@/components/shared/logo";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { SiteLink } from "./parts";
import { NAV, TRUST_PATH } from "./site-links";

/** The section in the upper part of the window, so the navigation can mark it. */
function useCurrentSection(): string | null {
  const pathname = usePathname();
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    const sections = NAV.map((n) => document.getElementById(n.id)).filter((s) => s !== null);
    if (sections.length === 0) return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting) visible.add(e.target.id);
          else visible.delete(e.target.id);
        setCurrent(NAV.find((n) => visible.has(n.id))?.id ?? null);
      },
      { rootMargin: "-25% 0px -65% 0px" },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, [pathname]);
  return pathname === TRUST_PATH ? "security" : current;
}

export function SiteHeader() {
  const current = useCurrentSection();
  return (
    <header data-sticky-header className="sticky top-0 z-40 border-b bg-surface">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-5 sm:px-8 xl:gap-8 2xl:max-w-[86rem]">
        <Link href="/" aria-label="CloudLedger home" className="shrink-0 rounded-md">
          <Logo />
        </Link>
        <nav aria-label="Primary" className="hidden flex-1 lg:block">
          <ul className="flex items-center gap-0.5 xl:gap-1">
            {NAV.map((n) => (
              <li key={n.id}>
                <SiteLink
                  href={`/#${n.id}`}
                  aria-current={current === n.id ? "location" : undefined}
                  className={cn(
                    "group relative flex h-10 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground xl:px-3",
                    "after:absolute after:inset-x-2.5 after:-bottom-3 after:h-0.5 after:scale-x-0 after:rounded-full after:bg-primary after:transition-transform",
                    "aria-[current]:font-medium aria-[current]:text-foreground aria-[current]:after:scale-x-100",
                  )}
                >
                  <n.icon
                    aria-hidden
                    className="size-4 transition-colors group-hover:text-primary group-aria-[current]:text-primary"
                  />
                  {n.label}
                </SiteLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <ThemeToggle />
          <Button asChild variant="ghost" className="hidden px-3 sm:inline-flex">
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild className="hidden sm:inline-flex">
            <Link href="/demo">Explore Live Demo</Link>
          </Button>
          <MobileMenu current={current} />
        </div>
      </div>
    </header>
  );
}

function MobileMenu({ current }: { current: string | null }) {
  const [open, setOpen] = useState(false);
  const target = useRef<string | null>(null);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) target.current = null;
        setOpen(next);
      }}
    >
      <SheetTrigger asChild>
        <Button variant="outline" size="icon" aria-label="Open menu" className="lg:hidden">
          <Menu aria-hidden />
        </Button>
      </SheetTrigger>
      <SheetContent
        className="sm:max-w-md [&>button]:translate-y-2"
        onCloseAutoFocus={(event) => {
          // After a jump to a section the keyboard continues there, not at the menu button.
          const section = target.current && document.getElementById(target.current);
          if (!section) return;
          event.preventDefault();
          section.focus({ preventScroll: true });
        }}
      >
        <SheetHeader className="h-16 shrink-0 justify-center py-0">
          <SheetTitle>
            <Logo />
            <span className="sr-only">menu</span>
          </SheetTitle>
          <SheetDescription className="sr-only">
            Pages and sections of this website
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-8 px-5 py-6">
          <nav aria-label="Mobile">
            <ul className="divide-y">
              {NAV.map((n) => (
                <li key={n.id}>
                  <SiteLink
                    href={`/#${n.id}`}
                    aria-current={current === n.id ? "location" : undefined}
                    onClick={() => {
                      target.current = n.id;
                      setOpen(false);
                    }}
                    className="group flex min-h-14 items-center gap-4 text-lg font-medium aria-[current]:text-primary"
                  >
                    <span className="flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <n.icon aria-hidden className="size-[18px]" />
                    </span>
                    {n.label}
                    <ArrowRight aria-hidden className="ml-auto size-4 text-muted-foreground" />
                  </SiteLink>
                </li>
              ))}
              <li className="grid gap-3 pt-6">
                <Button asChild className="h-12 text-base">
                  <Link href="/demo" onClick={() => setOpen(false)}>
                    Explore Live Demo
                  </Link>
                </Button>
                <Button asChild variant="outline" className="h-12 text-base">
                  <Link href="/login" onClick={() => setOpen(false)}>
                    Sign in
                  </Link>
                </Button>
              </li>
            </ul>
          </nav>
          <p className="text-sm text-muted-foreground">
            The demo needs no account and runs on synthetic data.
          </p>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
