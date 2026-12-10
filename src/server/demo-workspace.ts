import "server-only";
import { generateDemoDataset } from "@/lib/demo";
import { buildDemoSeedRows, insertDemoSeed } from "@/lib/demo/seed";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { getLiveSession } from "@/server/live-session";

/**
 * Authenticated demo workspace: a private, synthetic copy of the public demo estate that a
 * signed-in user owns and can fully interact with (statuses, budgets, classification, …).
 *
 * The organization is created through `create_organization` with the user's own session
 * (which enforces one demo workspace per user and rate limits). Only the synthetic estate
 * is then written with the privileged client, after re-validating that the target is a
 * demo organization owned by the caller and that the caller's session is still live.
 */

export const DEMO_WORKSPACE_NAME = "Atlas Cloud Partners (Demo)";

export class DemoWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DemoWorkspaceError";
  }
}

async function requireUser() {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) throw new DemoWorkspaceError("Sign in to create a demo workspace.");
  return { supabase, user };
}

/** Confirms with the privileged client that `orgId` is a demo organization owned by `userId`. */
async function assertOwnedDemoOrg(orgId: string, userId: string) {
  const db = createAdminClient();
  const { data, error } = await db
    .from("organization_members")
    .select("role, organizations!inner(id, is_demo)")
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new DemoWorkspaceError("Could not verify the demo workspace.");
  const org = data?.organizations as { is_demo: boolean } | undefined;
  if (!data || data.role !== "owner" || !org?.is_demo) {
    throw new DemoWorkspaceError("Only the owner of a demo workspace can do this.");
  }
}

export async function provisionDemoWorkspace(): Promise<{ organizationId: string }> {
  const { supabase, user } = await requireUser();
  const { data: orgId, error } = await supabase.rpc("create_organization", {
    p_name: DEMO_WORKSPACE_NAME,
    p_type: "msp",
    p_is_demo: true,
  });
  if (error || !orgId) {
    throw new DemoWorkspaceError(
      error?.code === "23505"
        ? "You already have a demo workspace."
        : error?.code === "54000"
          ? "Too many workspaces were created recently. Try again later."
          : "The demo workspace could not be created.",
    );
  }
  await assertOwnedDemoOrg(orgId, user.id);
  // The estate is written with the secret key: confirm the session is still live first.
  if (!(await getLiveSession(supabase)))
    throw new DemoWorkspaceError("Your session has ended. Sign in again.");

  const db = createAdminClient();
  try {
    const { data: environments, error: envError } = await db
      .from("environments")
      .select("id, name")
      .eq("organization_id", orgId);
    if (envError) throw envError;
    const rows = buildDemoSeedRows(generateDemoDataset(new Date()), {
      organizationId: orgId,
      ownerId: user.id,
      environments: environments ?? [],
    });
    // One transaction: the synthetic estate is written completely or not at all.
    await insertDemoSeed(db, rows, orgId, user.id);
  } catch {
    // Nothing of the estate was written; remove the empty organization as well and verify
    // that it is really gone before reporting a clean failure.
    // A rejected cleanup is treated like a failed one: its exception (which may carry
    // database text) never escapes or reaches a log (F-240).
    const cleanup = await db
      .from("organizations")
      .delete()
      .eq("id", orgId)
      .eq("is_demo", true)
      .select("id")
      .then(
        (r) => r,
        () => ({ data: null, error: { code: "unknown" } }),
      );
    console.error("[demo-workspace] seeding failed; the transaction was rolled back");
    if (cleanup.error || cleanup.data?.length !== 1) {
      console.error("[demo-workspace] removing the empty demo organization failed");
      throw new DemoWorkspaceError(
        "The demo workspace could not be filled with sample data. An empty demo workspace was left behind; reset it to try again.",
      );
    }
    throw new DemoWorkspaceError("The demo workspace could not be created.");
  }
  return { organizationId: orgId };
}

/**
 * Deletes the caller's demo workspace and provisions a fresh one with current dates. The
 * deletion runs as the signed-in user (`public.reset_demo_workspace`), which re-checks the live
 * session, ownership and demo status in one transaction (A06-003): an ended session deletes
 * nothing.
 */
export async function resetDemoWorkspace(orgId: string): Promise<{ organizationId: string }> {
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("reset_demo_workspace", { p_org: orgId });
  if (error)
    throw new DemoWorkspaceError(
      error.code === "42501"
        ? "Only the owner of a demo workspace can do this."
        : "The demo workspace could not be reset.",
    );
  return provisionDemoWorkspace();
}
