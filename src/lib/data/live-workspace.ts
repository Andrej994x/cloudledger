import type { SupabaseClient } from "@supabase/supabase-js";
import { isRole, ROLE_PERMISSIONS } from "@/lib/permissions";
import type { Database } from "@/types/database";
import { toOrganization } from "./mappers";
import { readSteady } from "./read-all";
import type { Workspace } from "./repository";

type Db = SupabaseClient<Database>;

/**
 * Resolves the signed-in user's active workspace through their own session (RLS applies).
 * Used by the `/app` server layout for the first render and by the browser to refresh it
 * after organization or profile changes.
 *
 * `preferredOrgId` (the active-organization cookie) wins when the user is still a member;
 * otherwise the profile default, then the first membership. Returns null when the user
 * belongs to no organization (onboarding).
 *
 * Permissions here only drive UI affordances; the database re-checks every operation.
 */
export async function loadLiveWorkspace(
  db: Db,
  userId: string,
  preferredOrgId: string | null,
): Promise<Workspace | null> {
  const [profileRes, rows] = await Promise.all([
    db
      .from("profiles")
      .select("email, full_name, avatar_path, default_organization_id")
      .eq("id", userId)
      .maybeSingle(),
    readSteady(
      "Organizations",
      (from, to) =>
        db
          .from("organization_members")
          .select("organization_id, role, client_access, organizations!inner(name, is_demo)")
          .eq("user_id", userId)
          .order("created_at")
          .order("organization_id")
          .range(from, to),
      (error) => {
        throw error;
      },
    ),
  ]);
  if (profileRes.error) throw profileRes.error;

  const memberships = rows.flatMap((m) => {
    const org = m.organizations as { name: string; is_demo: boolean } | null;
    if (!org || !isRole(m.role)) return [];
    return [
      {
        organizationId: m.organization_id,
        name: org.name,
        role: m.role,
        isDemo: org.is_demo,
        // Anything but "all" counts as restricted, so a wider choice is never offered by mistake.
        clientAccess: m.client_access === "all" ? ("all" as const) : ("restricted" as const),
      },
    ];
  });
  if (memberships.length === 0) return null;

  const profile = profileRes.data;
  const active =
    memberships.find((m) => m.organizationId === preferredOrgId) ??
    memberships.find((m) => m.organizationId === profile?.default_organization_id) ??
    memberships.find((m) => !m.isDemo) ??
    memberships[0]!;

  const { data: orgRow, error } = await db
    .from("organizations")
    .select("*")
    .eq("id", active.organizationId)
    .single();
  if (error) throw error;

  return {
    mode: "live",
    basePath: "/app",
    organization: toOrganization(orgRow),
    user: {
      id: userId,
      email: profile?.email ?? "",
      fullName: profile?.full_name ?? null,
      avatarPath: profile?.avatar_path ?? null,
    },
    role: active.role,
    permissions: ROLE_PERMISSIONS[active.role],
    clientAccess: active.clientAccess,
    memberships: memberships.map(({ clientAccess: _, ...m }) => m),
  };
}
