import type { Metadata } from "next";
import { SecurityPage } from "@/features/landing/security-page";

const TITLE = "Security and trust";
const DESCRIPTION =
  "How CloudLedger reads your cloud without being able to change it, protects credentials and separates customers, and what it does not claim.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/security" },
  openGraph: {
    type: "website",
    url: "/security",
    siteName: "CloudLedger",
    title: `${TITLE} — CloudLedger`,
    description: DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: `${TITLE} — CloudLedger`,
    description: DESCRIPTION,
  },
};

export default function Page() {
  return <SecurityPage />;
}
