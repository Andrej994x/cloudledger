import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import { Providers } from "@/components/providers";
import { appUrl } from "@/lib/env/public";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL(appUrl()),
  title: {
    default: "CloudLedger — Your entire cloud estate. One clear view.",
    template: "%s · CloudLedger",
  },
  description:
    "Read-only, multi-client cloud intelligence for MSPs and IT teams: inventory, infrastructure maps, costs, Microsoft security and Advisor, monitoring and changes across every Azure tenant you manage.",
  applicationName: "CloudLedger",
};

export const viewport: Viewport = {
  // The on-screen keyboard shrinks the page instead of covering it, so a dialog's buttons stay
  // reachable while typing (Chrome and Firefox on Android; iOS scrolls the page instead).
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0f17" },
  ],
};

/**
 * Reads the per-request CSP nonce set by src/proxy.ts. Reading request headers renders every page
 * per request, which nonce-based CSP requires (Next.js can only put a nonce on scripts it
 * renders for that request).
 */
export default async function RootLayout({ children }: LayoutProps<"/">) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
