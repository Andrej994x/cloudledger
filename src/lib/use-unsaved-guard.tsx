"use client";

import { useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * Asks before Escape, a click beside the panel or its cross throws away what was typed. "Cancel"
 * is a decision already, so it does not ask.
 */
export function useUnsavedGuard(dirty: boolean): {
  /** Runs `leave` now, or once the person agreed to lose the changes. */
  guard: (leave: () => void) => void;
  dialog: ReactNode;
} {
  const [leave, setLeave] = useState<(() => void) | null>(null);
  return {
    guard: (go) => (dirty ? setLeave(() => go) : go()),
    dialog: (
      <AlertDialog open={!!leave} onOpenChange={(open) => !open && setLeave(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>What you changed here is not saved yet.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => leave?.()}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
