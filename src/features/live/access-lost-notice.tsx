"use client";

import { useEffect } from "react";
import { toast } from "sonner";

const KEY = "cl_access_lost";

/** Remembers, for the next page only, which organization the member was taken out of. */
export function rememberLostOrganization(orgId: string) {
  try {
    window.sessionStorage.setItem(KEY, orgId);
  } catch {
    // Storage unavailable: the member still leaves, without the explanation.
  }
}

/**
 * Explains why another organization, or the start page, is open now. Opening the same
 * organization again means that only the sign-in had to be completed, and needs no message.
 */
export function AccessLostNotice({ organizationId }: { organizationId?: string }) {
  useEffect(() => {
    let lost: string | null = null;
    try {
      lost = window.sessionStorage.getItem(KEY);
      window.sessionStorage.removeItem(KEY);
    } catch {
      return;
    }
    if (!lost || lost === organizationId) return;
    toast.warning("You no longer have access to the organization that was open", {
      description: "Ask one of its owners if you think this is a mistake.",
      duration: Infinity,
    });
  }, [organizationId]);
  return null;
}
