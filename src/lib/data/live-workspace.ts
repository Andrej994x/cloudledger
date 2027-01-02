import type { SupabaseClient } from "@supabase/supabase-js";
import { isRole, ROLE_PERMISSIONS } from "@/lib/permissions";
import type { Database } from "@/types/database";
import { toOrganization } from "./mappers";
import { readSteady } from "./read-all";
import type { Workspace } from "./repository";

type Db = SupabaseClient<Database>;

/** The workspace of a signed-in member, with the clients their access is limited to. */
export interface LiveWorkspace extends Workspace {
  /** Ids in order; null when the member sees every client. */
  clientIds: readonly string[] | null;
}

/**
 * Resolves the signed-in user's active workspace through their own session (RLS applies).
 * Used by the `/app` server layout for the first render and by the browser, which asks again
 * while a page is open to notice access that was changed or taken away (`src/features/live`).
 *
 * `preferredOrgId` (the active-organization cookie) wins when the user is still a member;
 * otherwise the profile default, then the first membership. Returns null when the user
 * belongs to no organization (onboarding).
 *
 * Permissions here only drive UI affordances; the database re-checks every operation.
 *
 * `signal` stops the requests, so that reads nobody waits for do not hold up the next ones.
 */
export async function loadLiveWorkspace(
  db: Db,
  userId: string,
  preferredOrgId: string | null,
  signal: AbortSignal = new AbortController().signal,
): Promise<LiveWorkspace | null> {
  const fail = (error: unknown): never => {
    throw error;
  };
  const [profileRes, rows, assigned] = await Promise.all([
    db
      .from("profiles")
      .select("email, full_name, avatar_path, default_organization_id")
      .eq("id", userId)
      .abortSignal(signal)
      .maybeSingle(),
    readSteady(
      "Organizations",
      (from, to) =>
        db
          .from("organization_members")
          .select("organization_id, role, client_access, organizations!inner(*)")
          .eq("user_id", userId)
          .order("created_at")
          .order("organization_id")
          .range(from, to)
          .abortSignal(signal),
      fail,
    ),
    // Has rows only for members whose access is limited to some clients.
    readSteady(
      "Clients of the member",
      (from, to) =>
        db
          .from("client_members")
          .select("organization_id, client_id")
          .eq("user_id", userId)
          .order("client_id")
          .range(from, to)
          .abortSignal(signal),
      fail,
    ),
  ]);
  if (profileRes.error) throw profileRes.error;

  const memberships = rows.flatMap((m) => {
    const org = m.organizations as Database["public"]["Tables"]["organizations"]["Row"] | null;
    if (!org || !isRole(m.role)) return [];
    return [
      {
        org,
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

  return {
    mode: "live",
    basePath: "/app",
    organization: toOrganization(active.org),
    user: {
      id: userId,
      email: profile?.email ?? "",
      fullName: profile?.full_name ?? null,
      avatarPath: profile?.avatar_path ?? null,
    },
    role: active.role,
    permissions: ROLE_PERMISSIONS[active.role],
    clientAccess: active.clientAccess,
    clientIds:
      active.clientAccess === "all"
        ? null
        : assigned
            .filter((a) => a.organization_id === active.organizationId)
            .map((a) => a.client_id),
    memberships: memberships.map(({ clientAccess: _, org: __, ...m }) => m),
  };
}
