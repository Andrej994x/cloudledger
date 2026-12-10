import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { appUrl } from "@/lib/env/public";
import { emailTransport } from "@/lib/email";
import { invitationEmail } from "@/lib/email/templates";
import { STEP_UP_CODE } from "@/lib/mfa/step-up";
import { ROLE_LABELS, ROLES } from "@/lib/permissions";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { jsonError, rejectCrossSite } from "@/server/http";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const bodySchema = z.object({
  organizationId: uuid,
  email: z.string().trim().toLowerCase().email().max(254),
  role: z.enum(ROLES),
  clientAccess: z.enum(["all", "restricted"]),
  clientIds: z.array(uuid).max(200).default([]),
});

const INVITE_DAYS = 7;

/**
 * Creates an organization invitation. Authorization is enforced by RLS on
 * `organization_invitations` (requires `members.manage` in the organization) and the rate limit
 * by a trigger on the same table; this handler only generates the one-time token, stores its
 * SHA-256 hash and sends the email.
 */
export async function POST(request: Request) {
  const rejected = rejectCrossSite(request);
  if (rejected) return rejected;

  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) return jsonError(401, "Sign in required");

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "Invalid invitation");
  const body = parsed.data;
  if (body.clientAccess === "restricted" && body.clientIds.length === 0)
    return jsonError(400, "Choose at least one client for restricted access");

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();

  const { data: inserted, error } = await supabase
    .from("organization_invitations")
    .insert({
      organization_id: body.organizationId,
      email: body.email,
      role: body.role,
      client_access: body.clientAccess,
      client_ids: body.clientAccess === "restricted" ? body.clientIds : [],
      token_hash: tokenHash,
      invited_by: user.id,
      expires_at: expiresAt,
    })
    .select("id");
  if (error) {
    if (error.message === STEP_UP_CODE)
      return NextResponse.json(
        { error: "Confirm with your authenticator app to continue.", code: STEP_UP_CODE },
        { status: 403 },
      );
    if (error.code === "54000") return jsonError(429, "Too many invitations. Try again later.");
    if (error.code === "23505")
      return jsonError(409, "A pending invitation for this email already exists");
    // RLS rejection (no members.manage) and constraint failures look the same to the caller.
    return jsonError(403, "You cannot invite members to this organization");
  }
  // Database limit (trigger invitation_rate_limit): 30 per inviter and 100 per organization per
  // hour, for every insert path. A refused insert stores no row and records a security event
  // (A07-001), so it is recognised by the missing row rather than by an error.
  if (!inserted?.length) return jsonError(429, "Too many invitations. Try again later.");

  const [{ data: org }, { data: profile }] = await Promise.all([
    supabase.from("organizations").select("name").eq("id", body.organizationId).single(),
    supabase.from("profiles").select("full_name, email").eq("id", user.id).single(),
  ]);
  const url = `${appUrl()}/invite/${token}`;
  try {
    await emailTransport().send({
      to: body.email,
      ...invitationEmail({
        organizationName: org?.name ?? "CloudLedger",
        inviterName: profile?.full_name ?? profile?.email ?? "A colleague",
        roleLabel: ROLE_LABELS[body.role],
        url,
        expiresAt,
      }),
    });
  } catch {
    // The invitation exists; the inviter can still share the link below.
    return NextResponse.json({ inviteUrl: url, emailSent: false }, { status: 201 });
  }
  return NextResponse.json({ inviteUrl: url, emailSent: true }, { status: 201 });
}
