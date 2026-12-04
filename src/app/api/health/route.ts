import { NextResponse } from "next/server";

export const dynamic = "force-static";

/** Liveness probe. Reveals no configuration or dependency details. */
export function GET() {
  return NextResponse.json({ status: "ok" });
}
