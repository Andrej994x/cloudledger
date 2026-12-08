import Link from "next/link";
import type { ReactNode } from "react";
import { AuthVisual } from "@/components/layout/auth-visual";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Logo } from "@/components/shared/logo";

/**
 * Slightly roomier fields and a submit button with depth and a press response, scoped to
 * the auth pages so the shared form components stay unchanged elsewhere.
 */
const FORM_POLISH = [
  "[&_[data-slot=input]]:h-10",
  "[&_button[type=submit]]:h-10 [&_button[type=submit]]:shadow-md [&_button[type=submit]]:shadow-primary/20",
  "[&_button[type=submit]]:transition-[background-color,box-shadow,transform] [&_button[type=submit]]:duration-200",
  "[&_button[type=submit]:hover]:shadow-lg [&_button[type=submit]:hover]:shadow-primary/30",
  "motion-safe:[&_button[type=submit]:active]:translate-y-px",
].join(" ");

/**
 * Split-screen layout shared by the sign-in, sign-up and password pages: the form on the
 * left, the CloudLedger brand panel on the right (from the `lg` breakpoint; below it the
 * form takes the full width and the tagline moves under the logo).
 */
export function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="relative isolate flex min-h-dvh flex-col overflow-hidden px-5 py-6 sm:px-10 lg:py-8">
        {/* Soft brand light behind the form; purely decorative. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[420px] bg-[radial-gradient(60%_60%_at_50%_0%,color-mix(in_oklab,var(--primary)_12%,transparent),transparent_75%)] lg:bg-[radial-gradient(70%_60%_at_0%_0%,color-mix(in_oklab,var(--primary)_9%,transparent),transparent_75%)]"
        />

        <header className="flex items-center justify-between gap-4">
          <Link
            href="/"
            aria-label="CloudLedger home"
            className="rounded-md transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <Logo />
          </Link>
          <ThemeToggle />
        </header>

        <main className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-[400px] motion-safe:animate-auth-enter">
            {/* Below `lg` the brand panel is hidden; this compact band carries the tagline. */}
            <div className="relative isolate mb-8 overflow-hidden rounded-xl bg-sidebar px-5 py-4 shadow-lg shadow-black/10 lg:hidden">
              <div
                aria-hidden
                className="absolute inset-0 -z-10 bg-[radial-gradient(70%_120%_at_100%_0%,color-mix(in_oklab,var(--primary)_55%,transparent),transparent_70%),radial-gradient(50%_120%_at_0%_100%,color-mix(in_oklab,var(--chart-3)_25%,transparent),transparent_70%)]"
              />
              <div
                aria-hidden
                className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,rgb(255_255_255/0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.06)_1px,transparent_1px)] [mask-image:linear-gradient(to_left,black,transparent)] bg-[size:22px_22px]"
              />
              <p className="text-base leading-snug font-semibold tracking-tight text-white">
                Your entire cloud estate.{" "}
                <span className="bg-gradient-to-r from-sidebar-primary to-chart-3 bg-clip-text text-transparent">
                  One clear view.
                </span>
              </p>
              <p className="mt-1 text-xs text-sidebar-foreground">
                Read-only by design · Encrypted credentials
              </p>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="mt-2 text-sm text-muted-foreground">{description}</p>}
            <div className={`mt-8 ${FORM_POLISH}`}>{children}</div>
          </div>
        </main>

        {/* Inline links are underlined, not distinguished by colour alone (F-16). */}
        <footer className="text-center text-xs text-muted-foreground lg:text-left">
          Read-only cloud intelligence ·{" "}
          <Link
            href="/demo"
            className="underline underline-offset-2 transition-colors hover:text-foreground hover:decoration-2"
          >
            Try the demo
          </Link>
        </footer>
      </div>

      <AuthVisual />
    </div>
  );
}
