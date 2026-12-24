import { ArrowRight, MonitorPlay } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AuthVisual } from "@/components/layout/auth-visual";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Logo } from "@/components/shared/logo";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";

/**
 * Roomier fields and a submit button with depth and a press response, scoped to the auth
 * pages so the shared form components stay unchanged elsewhere.
 */
const FORM_POLISH = [
  "[&_[data-slot=input]]:h-11 [&_[data-slot=input]]:px-3.5",
  "[&_button[type=submit]]:h-11 [&_button[type=submit]]:text-[15px] [&_button[type=submit]]:font-semibold",
  "[&_button[type=submit]]:shadow-md [&_button[type=submit]]:shadow-primary/20",
  "[&_button[type=submit]]:transition-[background-color,box-shadow,transform] [&_button[type=submit]]:duration-200",
  "[&_button[type=submit]:hover]:shadow-lg [&_button[type=submit]:hover]:shadow-primary/30",
  "motion-safe:[&_button[type=submit]:active]:translate-y-px",
  // Low laptop windows; touch screens keep the larger targets.
  "compact:pointer-fine:[&_[data-slot=input]]:h-10 compact:pointer-fine:[&_button[type=submit]]:h-10",
].join(" ");

/**
 * Split-screen layout shared by the sign-in, sign-up and password pages: the form on the
 * left, the CloudLedger brand panel on the right (from the `lg` breakpoint; below it the
 * form takes the full width and a compact band carries the tagline).
 *
 * `compact:` tightens the spacing in low laptop windows, so that the sign-in form up to its
 * button is visible at 1280×720 and 1366×768 with the browser's bars. Longer pages scroll.
 */
export function AuthShell({
  title,
  description,
  children,
  showDemoLink = true,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** The "Explore the live demo" link under the form (off where it would distract). */
  showDemoLink?: boolean;
}) {
  return (
    <div className="grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="relative isolate flex min-h-dvh flex-col overflow-hidden px-5 py-6 sm:px-10 lg:py-8 compact:py-4">
        {/* Soft brand gradient behind the form; purely decorative. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(80%_45%_at_0%_0%,color-mix(in_oklab,var(--primary)_11%,transparent),transparent_70%),radial-gradient(70%_40%_at_100%_100%,color-mix(in_oklab,var(--chart-3)_7%,transparent),transparent_70%),linear-gradient(to_bottom,var(--background),color-mix(in_oklab,var(--primary)_4%,var(--background)))]"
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

        <main className="flex flex-1 items-center justify-center py-10 compact:py-4">
          <div className="w-full max-w-[440px] motion-safe:animate-auth-enter">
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
            <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight sm:text-3xl compact:text-2xl">
              {title}
            </h1>
            {description && (
              <p className="mt-2.5 text-[15px] leading-relaxed text-pretty text-muted-foreground compact:mt-1 compact:text-sm">
                {description}
              </p>
            )}
            <div className={`mt-8 compact:mt-4 ${FORM_POLISH}`}>{children}</div>

            {showDemoLink && (
              <Link
                href="/demo"
                className="group mt-8 flex items-center gap-3.5 rounded-xl border bg-surface/80 px-4 py-3.5 shadow-xs transition-[border-color,box-shadow,background-color] duration-200 hover:border-primary/40 hover:bg-surface hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none compact:mt-4 compact:py-2"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary compact:size-9">
                  <MonitorPlay aria-hidden className="size-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-foreground">
                    Explore the live demo
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    No account needed · synthetic data in your browser
                  </span>
                </span>
                <ArrowRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground transition-[color,transform] duration-200 group-hover:text-primary motion-safe:group-hover:translate-x-0.5"
                />
              </Link>
            )}
          </div>
        </main>

        <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground lg:justify-between">
          <span>CloudLedger · Read-only cloud intelligence</span>
          <nav aria-label="Legal" className="flex gap-4">
            <Link
              href={TERMS_PATH}
              className="underline-offset-2 hover:text-foreground hover:underline"
            >
              Terms
            </Link>
            <Link
              href={PRIVACY_PATH}
              className="underline-offset-2 hover:text-foreground hover:underline"
            >
              Privacy
            </Link>
          </nav>
        </footer>
      </div>

      <AuthVisual />
    </div>
  );
}
