import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/shared/logo";

/** Centered card layout for sign-in, sign-up, onboarding and invitation pages. */
export function AuthCard({
  title,
  description,
  children,
  wide,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-muted/40 px-4 py-10">
      <header className="mb-8">
        <Link href="/" aria-label="CloudLedger home">
          <Logo />
        </Link>
      </header>
      <main
        className={`w-full rounded-xl border bg-card p-6 shadow-sm sm:p-8 ${wide ? "max-w-2xl" : "max-w-md"}`}
      >
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>}
        <div className="mt-6">{children}</div>
      </main>
      {/* Inline links are underlined, not distinguished by colour alone (F-16). */}
      <footer className="mt-6 text-xs text-muted-foreground">
        Read-only cloud intelligence ·{" "}
        <Link href="/demo" className="underline underline-offset-2 hover:decoration-2">
          Try the demo
        </Link>
      </footer>
    </div>
  );
}
