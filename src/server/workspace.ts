import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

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
  const workspace = await loadLiveWorkspace(
    supabase,
    user.id,
    preferred && UUID_RE.test(preferred) ? preferred : null,
  );
  if (!workspace) redirect("/onboarding");
  return workspace;
});
