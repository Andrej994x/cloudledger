import type { LiveWorkspace } from "./live-workspace";

type Access = Pick<LiveWorkspace, "role" | "permissions" | "clientAccess" | "clientIds">;

/**
 * What changed between two reads of a member's own access. `less`: a permission or a client is
 * gone, so nothing loaded before may stay. `more`: everything loaded before is still allowed.
 * For the screen only; the database decides on every request.
 */
export function compareAccess(before: Access, now: Access): "same" | "more" | "less" {
  if (before.permissions.some((p) => !now.permissions.includes(p))) return "less";
  if (now.clientIds) {
    if (!before.clientIds) return "less";
    const left = new Set(now.clientIds);
    if (before.clientIds.some((id) => !left.has(id))) return "less";
  }
  return before.role === now.role &&
    before.clientAccess === now.clientAccess &&
    before.clientIds?.length === now.clientIds?.length
    ? "same"
    : "more";
}
