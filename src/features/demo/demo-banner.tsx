"use client";

import { ArrowLeft, Compass, FlaskConical, Github, RotateCcw, UserPlus } from "lucide-react";
import Link from "next/link";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SOURCE_CODE_URL } from "@/lib/env/public";

export function DemoBanner({ onReset, onTour }: { onReset: () => void; onTour: () => void }) {
  return (
    <div
      role="region"
      aria-label="Demo mode"
      className="border-b border-warning/30 bg-warning-soft text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:px-5">
        <p className="flex items-center gap-2 font-medium text-warning">
          <FlaskConical aria-hidden className="size-4" />
          Demo Mode — Synthetic Data
        </p>
        <p className="hidden text-muted-foreground xl:block">
          Fictional companies and resources. Nothing here touches real cloud accounts.
        </p>
        <div className="flex flex-wrap items-center gap-1 max-sm:-mx-2 sm:ml-auto">
          <Button asChild variant="ghost" size="xs">
            <Link href="/">
              <ArrowLeft aria-hidden /> Back to Home
            </Link>
          </Button>
          <Button asChild variant="ghost" size="xs">
            <a href={SOURCE_CODE_URL} target="_blank" rel="noreferrer">
              <Github aria-hidden /> View Source Code
            </a>
          </Button>
          <Button variant="ghost" size="xs" onClick={onTour}>
            <Compass aria-hidden /> Tour
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="xs">
                <RotateCcw aria-hidden /> Reset Demo
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Reset the demo?</AlertDialogTitle>
                <AlertDialogDescription>
                  Status changes, budgets, classifications and read notifications you made in this
                  browser are cleared. The synthetic estate is restored to its original state.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={onReset}>Reset demo</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button asChild size="xs">
            <Link href="/signup">
              <UserPlus aria-hidden /> Create Account
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
