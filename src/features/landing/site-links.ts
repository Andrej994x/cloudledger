import {
  Cable,
  CircleHelp,
  LayoutGrid,
  Mail,
  Route,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";

export const TRUST_PATH = "/security";
export const CONTACT_PATH = "/#contact";

/** Sections of the home page. The links work from every public page. */
export const NAV: { id: string; label: string; icon: LucideIcon }[] = [
  { id: "platform", label: "Platform", icon: LayoutGrid },
  { id: "how-it-works", label: "How it works", icon: Route },
  { id: "integrations", label: "Integrations", icon: Cable },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "contact", label: "Contact", icon: Mail },
  { id: "faq", label: "FAQ", icon: CircleHelp },
];

export const FOOTER: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: "Platform",
    links: [
      { href: "/#platform", label: "Features" },
      { href: "/#how-it-works", label: "How it works" },
      { href: "/#integrations", label: "Integrations" },
      { href: "/demo", label: "Live demo" },
    ],
  },
  {
    title: "Solutions",
    links: [
      { href: "/#managed-service-providers", label: "MSPs" },
      { href: "/#devops-teams", label: "Cloud and DevOps teams" },
      { href: "/#finops-teams", label: "FinOps teams" },
      { href: "/#cloud-administrators", label: "IT administrators" },
    ],
  },
  {
    title: "Trust & Legal",
    links: [
      { href: TRUST_PATH, label: "Security & Trust" },
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/terms", label: "Terms of Service" },
    ],
  },
  {
    title: "Resources",
    links: [
      { href: "/#faq", label: "FAQ" },
      { href: `${TRUST_PATH}#permissions`, label: "Azure permissions" },
      { href: "/#get-started", label: "Getting started" },
      { href: "/signup", label: "Create an account" },
      { href: CONTACT_PATH, label: "Contact us" },
    ],
  },
];
