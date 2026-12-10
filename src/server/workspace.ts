import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { isSessionEnded, SESSION_ENDED_PATH } from "@/lib/supabase/session-ended";
import { getMfaStatus, mfaPath, needsMfa } from "@/server/mfa";
import { requireTermsAccepted } from "@/server/terms";

/** Cookie holding the active organization id. A hint only: membership is re-checked. */
export const ACTIVE_ORG_COOKIE = "cl_org";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const activeOrgCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 365,
};

/** Verified user or a redirect to sign-in. */
export const requireUser = cache(async (next = "/app") => {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return { supabase, user };
});

/** Active workspace for `/app`, or a redirect to sign-in / onboarding. */
export const getLiveWorkspace = cache(async () => {
  const { supabase, user } = await requireUser();
  const preferred = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value ?? null;
  let workspace: Awaited<ReturnType<typeof loadLiveWorkspace>>;
  try {
    // Two-step verification first: without it the database returns no organization data
    // (`private.mfa_satisfied`), which would otherwise look like "no workspace yet".
    if (needsMfa(await getMfaStatus(supabase))) redirect(mfaPath());
    // The current Terms first (OD-03): without them the database returns no organization data
    // either (`private.terms_accepted` in `private.mfa_satisfied`).
    await requireTermsAccepted(supabase, "/app");
    workspace = await loadLiveWorkspace(
      supabase,
      user.id,
      preferred && UUID_RE.test(preferred) ? preferred : null,
    );
  } catch (error) {
    // The token is signed but its session has ended (account deleted, or signed out
    // elsewhere): clear it and sign in again instead of showing an error page.
    if (isSessionEnded(error)) redirect(SESSION_ENDED_PATH);
    throw error;
  }
  if (!workspace) redirect("/onboarding");
  return workspace;
});
