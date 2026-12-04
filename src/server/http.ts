import "server-only";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/env/public";

/** JSON error response that never includes internal details. */
export function jsonError(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * CSRF defence for cookie-authenticated JSON endpoints: the request must be JSON (a plain
 * HTML form cannot send that content type) and, when the browser sends an Origin header, it
 * must be this application's origin.
 */
export function rejectCrossSite(request: Request): NextResponse | null {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json"))
    return jsonError(415, "Expected application/json");
  const origin = request.headers.get("origin");
  if (origin) {
    const allowed = new Set([appUrl(), new URL(request.url).origin]);
    if (!allowed.has(origin)) return jsonError(403, "Cross-site request rejected");
  }
  return null;
}
