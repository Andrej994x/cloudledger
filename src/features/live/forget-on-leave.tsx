"use client";

import { useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";
import { askOtherTabs } from "@/lib/data/access-channel";

/**
 * Nothing that was loaded in the application stays in the memory of the tab once its pages are
 * left. Signing out does not load a new document, so the next person to sign in here would
 * otherwise start with the data of the one before.
 */
export function ForgetOnLeave() {
  const pathname = usePathname();
  const qc = useQueryClient();
  const inApp = pathname === "/app" || !!pathname?.startsWith("/app/");
  useEffect(() => {
    if (inApp) return;
    qc.removeQueries({ type: "inactive" });
    qc.getMutationCache().clear();
  }, [inApp, qc]);
  useEffect(() => {
    if (pathname !== "/login") return;
    // Signed-in visitors never see this page: the session of the other tabs has ended too.
    toast.dismiss();
    askOtherTabs();
  }, [pathname]);
  return null;
}
