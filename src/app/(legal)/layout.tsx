import { AlertTriangle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Logo } from "@/components/shared/logo";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";

// Draft documents: kept out of search results until approved (docs/LEGAL_REVIEW.md).
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link
            href="/"
            aria-label="CloudLedger home"
            className="rounded-md transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <Logo />
          </Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-10 sm:px-8">
        <p
          role="note"
          className="mb-8 flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            <strong className="font-semibold">Draft — pending legal approval.</strong> This document
            is a working draft prepared for review and is not yet final. Bracketed placeholders will
            be completed before CloudLedger is offered publicly.
          </span>
        </p>
        <article className="legal-prose">{children}</article>
        <nav
          aria-label="Legal documents"
          className="mt-12 flex flex-wrap gap-x-6 gap-y-2 border-t pt-6 text-sm"
        >
          <Link href={TERMS_PATH} className="text-primary underline-offset-2 hover:underline">
            Terms of Service
          </Link>
          <Link href={PRIVACY_PATH} className="text-primary underline-offset-2 hover:underline">
            Privacy Policy
          </Link>
          <Link href="/signup" className="text-primary underline-offset-2 hover:underline">
            Create an account
          </Link>
        </nav>
      </main>
    </div>
  );
}
