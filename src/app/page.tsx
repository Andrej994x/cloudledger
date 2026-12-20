import type { Metadata } from "next";
import { LandingPage } from "@/features/landing/landing-page";

const TITLE = "CloudLedger — Your entire cloud estate. One clear view.";
const DESCRIPTION =
  "Read-only, multi-client cloud intelligence for MSPs and IT teams. Inventory, infrastructure maps, costs, Microsoft security and Advisor, monitoring and change history across every Azure tenant you manage.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "CloudLedger",
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function Home() {
  return <LandingPage />;
}
