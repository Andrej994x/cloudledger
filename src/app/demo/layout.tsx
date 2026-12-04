import type { Metadata } from "next";
import { DemoRoot } from "@/features/demo/demo-root";

export const metadata: Metadata = {
  title: "Interactive demo",
  description:
    "Explore CloudLedger with a synthetic MSP estate: three clients on Azure, inventory, infrastructure maps, costs, security findings and more. No sign-up required.",
  robots: { index: true, follow: true },
};

export default function DemoLayout({ children }: LayoutProps<"/demo">) {
  return <DemoRoot>{children}</DemoRoot>;
}
