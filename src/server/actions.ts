"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import {
  DemoWorkspaceError,
  provisionDemoWorkspace,
  resetDemoWorkspace as resetDemo,
} from "@/server/demo-workspace";
import { ACTIVE_ORG_COOKIE, activeOrgCookieOptions, UUID_RE } from "@/server/workspace";

/**
 * Server Functions for session-level workspace operations. Each one re-verifies the caller
 * (Server Functions are reachable by direct POST) and relies on RLS or SECURITY DEFINER
 * RPCs with their own checks for authorization. Errors are returned as user-facing
 * messages; internal details are never sent to the browser.
 */

type ActionResult = { error: string } | undefined;

async function authed() {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  return { supabase, user };
}

async function setActiveOrg(orgId: string) {
  (await cookies()).set(ACTIVE_ORG_COOKIE, orgId, activeOrgCookieOptions);
}

export async function switchOrganization(orgId: string): Promise<ActionResult> {
  if (typeof orgId !== "string" || !UUID_RE.test(orgId)) return { error: "Unknown organization" };
  const { supabase, user } = await authed();
  if (!user) redirect("/login");
  const { data } = await supabase
    .from("organization_members")
    .select("organization_id")
    .eq("organization_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!data) return { error: "You are not a member of that organization" };
  await setActiveOrg(orgId);
  redirect("/app");
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(ACTIVE_ORG_COOKIE);
  redirect("/login");
}

const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(80),
  type: z.enum(["msp", "consulting", "internal_it", "other"]),
});

export async function createOrganization(input: {
  name: string;
  type: string;
}): Promise<ActionResult> {
  const parsed = createOrgSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the organization name and type" };
  const { supabase, user } = await authed();
  if (!user) redirect("/login?next=/onboarding");
  const { data: orgId, error } = await supabase.rpc("create_organization", {
    p_name: parsed.data.name,
    p_type: parsed.data.type,
    p_is_demo: false,
  });
  if (error || !orgId)
    return {
      error:
        error?.code === "54000"
          ? "Organization limit reached or too many created recently. Try again later."
          : "The organization could not be created.",
    };
  await setActiveOrg(orgId);
  redirect("/app/connections?welcome=1");
}

export async function createDemoWorkspace(): Promise<ActionResult> {
  let orgId: string;
  try {
    orgId = (await provisionDemoWorkspace()).organizationId;
  } catch (e) {
    return {
      error:
        e instanceof DemoWorkspaceError ? e.message : "The demo workspace could not be created.",
    };
  }
  await setActiveOrg(orgId);
  redirect("/app");
}

export async function resetDemoWorkspace(orgId: string): Promise<ActionResult> {
  if (typeof orgId !== "string" || !UUID_RE.test(orgId)) return { error: "Unknown workspace" };
  let next: string;
  try {
    next = (await resetDemo(orgId)).organizationId;
  } catch (e) {
    return {
      error: e instanceof DemoWorkspaceError ? e.message : "The demo workspace could not be reset.",
    };
  }
  await setActiveOrg(next);
  redirect("/app");
}

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

export async function acceptInvitation(token: string): Promise<ActionResult> {
  if (typeof token !== "string" || !TOKEN_RE.test(token))
    return { error: "This invitation link is not valid." };
  const { supabase, user } = await authed();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/invite/${token}`)}`);
  // Failures are returned as an outcome rather than raised, so every attempt (including a
  // failed one) commits its rate-limit hit (F-21).
  const { data, error } = await supabase.rpc("accept_invitation", { p_token: token }).maybeSingle();
  const outcome = error ? null : data?.outcome;
  if (outcome !== "accepted" || !data?.organization_id) {
    const message =
      outcome === "wrong_account"
        ? "This invitation was sent to a different email address. Sign in with that address to accept it."
        : outcome === "rate_limited"
          ? "Too many attempts. Try again later."
          : "This invitation is invalid, already used or expired. Ask for a new one.";
    return { error: message };
  }
  await setActiveOrg(data.organization_id);
  redirect("/app");
}
