"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";

/**
 * Policy upgrades (OD-04): the password policy rose to 16 UTF-8 bytes. Existing passwords keep
 * working (Supabase Auth checks the policy when a password is set, not at sign-in), but a
 * password sign-in reports one that no longer meets it (`weakPassword`). The sign-in form sets
 * this flag; once the user is in the app they are asked, once per sign-in, to change it.
 */
export const PASSWORD_POLICY_FLAG = "cl_password_policy_upgrade";

export function markPasswordPolicyUpgrade() {
  try {
    window.sessionStorage.setItem(PASSWORD_POLICY_FLAG, "1");
  } catch {
    // Storage unavailable: the user is not reminded, sign-in is unaffected.
  }
}

export function PasswordPolicyNotice() {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (!pathname?.startsWith("/app")) return;
    let flagged = false;
    try {
      flagged = window.sessionStorage.getItem(PASSWORD_POLICY_FLAG) === "1";
      if (flagged) window.sessionStorage.removeItem(PASSWORD_POLICY_FLAG);
    } catch {
      return;
    }
    if (!flagged) return;
    toast.warning("Your password no longer meets the password requirements", {
      description:
        "It still works, but choose a new one of at least 16 bytes under Settings → Profile.",
      duration: Infinity,
      action: {
        label: "Change password",
        onClick: () => router.push("/app/settings?tab=profile"),
      },
    });
  }, [pathname, router]);
  return null;
}
