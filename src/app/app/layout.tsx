import type { Metadata } from "next";
import { LiveRoot } from "@/features/live/live-root";
import { getLiveWorkspace } from "@/server/workspace";

export const metadata: Metadata = {
  title: { default: "Dashboard", template: "%s · CloudLedger" },
  robots: { index: false, follow: false },
};

/**
 * Authenticated product. The proxy redirects anonymous visitors, and this layout verifies
 * the session again and resolves the active organization before anything renders.
 */
export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const workspace = await getLiveWorkspace();
  return <LiveRoot initialWorkspace={workspace}>{children}</LiveRoot>;
}
