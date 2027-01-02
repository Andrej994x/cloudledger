"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { LiveWorkspace } from "@/lib/data/live-workspace";
import {
  CONFIRMED_FOR_MS,
  nextCheckNumber,
  takesAway,
  type AccessCheck,
  type AccessQuery,
} from "./live-access";

/**
 * Hides the whole page, open dialogs included, while nobody knows whether the member may still
 * see it: after a pause or without a connection for longer than `CONFIRMED_FOR_MS`, and when the
 * browser brings the page back from its history. Also between an answer that takes something away
 * and the moment the page is drawn again with it (`drawn`). Otherwise the page stays as it is
 * underneath, so nothing typed is lost when the access turns out to be the same.
 *
 * A native modal dialog, because it also covers what other dialogs draw and keeps the keyboard and
 * screen readers out. `globals.css` hides the rest of the page, on paper too.
 */
export function AccessVeil({ query, drawn }: { query: AccessQuery; drawn: LiveWorkspace }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLDialogElement>(null);
  /** The first check that counts: one that began after the page came back from the history. */
  const needed = useRef(0);
  const { queryKey } = query;
  const { isFetching, isError, refetch } = useQuery({ ...query, enabled: false });

  useEffect(() => {
    const dialog = ref.current!;
    let timer: number | undefined;

    const show = (veiled: boolean) => {
      if (veiled === dialog.open) return;
      if (!veiled) return dialog.close();
      // An open dialog of the page marks everything beside it as hidden for screen readers.
      dialog.removeAttribute("aria-hidden");
      dialog.showModal();
    };
    const sync = () => {
      window.clearTimeout(timer);
      const check = qc.getQueryData<AccessCheck>(queryKey);
      if (check?.state !== "member" || takesAway(drawn, check)) return show(true);
      const age = Date.now() - check.askedAt;
      // A negative age: the computer's clock was set back.
      const veiled = check.number < needed.current || age < 0 || age >= CONFIRMED_FOR_MS;
      show(veiled);
      if (!veiled) timer = window.setTimeout(sync, CONFIRMED_FOR_MS - age);
    };
    // The browser may keep the page and show it again with "Back". It is hidden before that, so
    // not even its first picture shows the data.
    const pause = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      needed.current = nextCheckNumber();
      sync();
    };
    const resume = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      needed.current = nextCheckNumber();
      sync();
      void refetch();
    };
    const unsubscribe = qc.getQueryCache().subscribe(sync);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", sync);
    dialog.addEventListener("close", sync);
    sync();
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", sync);
      dialog.removeEventListener("close", sync);
    };
  }, [qc, queryKey, refetch, drawn]);

  const failed = isError && !isFetching;
  return (
    <dialog
      ref={ref}
      data-access-veil
      aria-labelledby="access-veil-title"
      onCancel={(e) => e.preventDefault()}
      className="pointer-events-auto fixed inset-0 m-0 hidden size-full max-h-none max-w-none place-items-center border-0 bg-background p-6 text-foreground open:grid"
    >
      <div className="access-veil-text grid max-w-md justify-items-center gap-3 text-center">
        <h2 id="access-veil-title" className="text-lg font-semibold">
          {failed ? "Your access could not be checked" : "Checking your access"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {failed
            ? "CloudLedger hides the page until it can confirm that you may still see it. Check your internet connection. What you typed is not lost."
            : "The page appears again as soon as your access is confirmed."}
        </p>
        <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
          {isFetching ? "Checking…" : "Check again"}
        </Button>
      </div>
    </dialog>
  );
}
