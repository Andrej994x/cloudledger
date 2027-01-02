import "server-only";
import { readSteady } from "@/lib/data/read-all";
import { failedCheckHealth } from "@/lib/domain/access-health";
import type { GraphWarningCode } from "@/lib/validation/connections";
import type { UserDb } from "@/server/connection-guards";
import type { GraphAccessCheck } from "@/server/graph-access";

/** Shared by the Server Functions that connect Microsoft Graph; not callable from a browser. */

export interface GraphWarning {
  code: GraphWarningCode;
  text: string;
}

/**
 * What the person should know before this tenant is read for this client. Only connections the
 * caller can see are considered, so nothing about other clients or organizations is disclosed.
 *
 * An administrator with access to some clients only is told, for every tenant and in the same words, that
 * the list may be incomplete. That depends on their own access alone. A note shown only when a
 * client they cannot see uses the tenant would answer exactly the question they may not ask: any
 * tenant ID can be tried here, before an application or a secret is checked (CX-B-01).
 *
 * Null when it could not be found out; then nothing may be connected without the warning.
 * `connected`: this client already reads this directory, so another connection would be refused.
 */
export async function warningsFor(
  supabase: UserDb,
  input: { clientId: string; organizationId: string; tenantId: string; userId: string },
): Promise<{ warnings: GraphWarning[]; connected: boolean } | null> {
  const [rows, { data: member, error: memberError }] = await Promise.all([
    // Every connection: beyond the first 1,000 a tenant that is used already would look free (L-04).
    readSteady(
      "Connections",
      (from, to) =>
        supabase
          .from("cloud_connections")
          .select("id, provider, client_id, external_tenant_id, status, clients(name)")
          .eq("organization_id", input.organizationId)
          .neq("status", "disabled")
          .order("id")
          .range(from, to),
      (e) => {
        throw new Error(e.message);
      },
    ).catch(() => null),
    supabase
      .from("organization_members")
      .select("client_access")
      .eq("organization_id", input.organizationId)
      .eq("user_id", input.userId)
      .maybeSingle(),
  ]);
  if (!rows || memberError || !member) return null;
  const tenant = input.tenantId.toLowerCase();
  const inTenant = (r: (typeof rows)[number]) => r.external_tenant_id?.toLowerCase() === tenant;
  const warnings: GraphWarning[] = [];
  const azure = rows.filter((r) => r.client_id === input.clientId && r.provider === "azure");
  if (azure.length > 0 && !azure.some(inTenant))
    warnings.push({
      code: "other_tenant",
      text: "This client's Azure connection belongs to a different Microsoft Entra tenant. Names in Azure role assignments resolve only within the same tenant.",
    });
  const others = [
    ...new Set(
      rows
        .filter((r) => r.client_id !== input.clientId && inTenant(r))
        .map((r) => (r.clients as { name?: string } | null)?.name ?? "another client"),
    ),
  ].sort();
  if (others.length > 0)
    warnings.push({
      code: "tenant_in_other_clients",
      text: `This tenant is already used by ${others.join(", ")}. Each client gets its own connection and its own copy, and each copy holds the whole tenant: members who may see only this client will also see the people, groups and applications of the others.`,
    });
  if (member.client_access !== "all")
    warnings.push({
      code: "unseen_clients",
      text: "You see only the clients you were given access to. This note appears for every tenant, because CloudLedger does not tell you whether a client you cannot see uses this one. The connection holds a copy of the whole tenant: members who may see only this client will see all its people, groups and applications. If the tenant may belong to more than one client, ask an owner or administrator who sees every client first.",
    });
  return {
    warnings,
    connected: rows.some(
      (r) =>
        r.client_id === input.clientId &&
        r.provider === "microsoft_graph" &&
        r.status !== "disabled" &&
        inTenant(r),
    ),
  };
}

export function accessError(access: Extract<GraphAccessCheck, { ok: false }>) {
  const field = {
    tenant: "tenantId",
    application: "applicationId",
    secret: "clientSecret",
    permission: undefined,
    other: undefined,
  }[access.reason];
  const error = access.permissions ? `${access.message} Nothing was saved.` : access.message;
  return {
    ok: false as const,
    error,
    ...(field ? { field } : {}),
    health: failedCheckHealth("graph", access),
  };
}
