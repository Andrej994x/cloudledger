import type { Metadata } from "next";
import { LandingPage } from "@/features/landing/landing-page";

const TITLE = "CloudLedger — Your cloud. Connected. Understood.";
const DESCRIPTION =
  "One read-only platform for the infrastructure, costs, security and operations of every client. Connect Microsoft Azure today, or explore the live demo without an account.";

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
