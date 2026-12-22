import {
  ArrowRight,
  Building2,
  Check,
  Cloud,
  Code2,
  FileText,
  Radar,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
  Cable,
  X,
  type LucideIcon,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { LogoMark } from "@/components/shared/logo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import dashboardDark from "../../../public/screenshots/dashboard-dark.jpg";
import dashboardLight from "../../../public/screenshots/dashboard-light.jpg";
import phoneDark from "../../../public/screenshots/dashboard-mobile-dark.jpg";
import phoneLight from "../../../public/screenshots/dashboard-mobile-light.jpg";
import { Container, FlowLine, Section, SectionHeading } from "./parts";
import { TRUST_PATH } from "./site-links";

/* ------------------------------------------------------------------ Product preview */

const DEMO_PAGES = [
  { href: "/demo", label: "Dashboard" },
  { href: "/demo/inventory", label: "Inventory" },
  { href: "/demo/map", label: "Infrastructure map" },
  { href: "/demo/costs", label: "Costs" },
  { href: "/demo/security", label: "Security" },
  { href: "/demo/actions", label: "Action Center" },
];

/** Imported, so a new screenshot gets a new address and no cache shows the previous one. */
const SCREENSHOTS = [
  { wide: dashboardLight, phone: phoneLight, className: "dark:hidden" },
  { wide: dashboardDark, phone: phoneDark, className: "hidden dark:block" },
];

/** The one screenshot of the site: the current public demo (`pnpm screenshots`). */
export function Preview() {
  const alt =
    "The CloudLedger dashboard in the public demo with synthetic data for several clients: costs, Azure Advisor recommendations, Microsoft Secure Score and resources";
  return (
    <Section titleId="preview-title">
      <SectionHeading id="preview-title" title="This is the product, not a mockup">
        The demo is the same application, filled with a synthetic estate of several clients. Filter
        it, open a resource, change a status. Your changes stay in your browser.
      </SectionHeading>
      <figure className="mt-12 overflow-hidden rounded-xl border bg-card shadow-[0_32px_64px_-32px_rgb(15_23_42/0.35)]">
        {SCREENSHOTS.map((shot) => (
          <div key={shot.className} className={shot.className}>
            <Image
              src={shot.wide}
              alt={alt}
              sizes="(min-width: 1440px) 1320px, 100vw"
              className="hidden h-auto w-full sm:block"
            />
            <Image src={shot.phone} alt={alt} sizes="100vw" className="h-auto w-full sm:hidden" />
          </div>
        ))}
      </figure>
      <div className="mt-8 flex flex-wrap items-center gap-x-8 gap-y-5">
        <Button asChild className="h-12 px-6 text-base">
          <Link href="/demo">
            Explore Live Demo <ArrowRight aria-hidden />
          </Link>
        </Button>
        <nav aria-label="Pages of the demo">
          <ul className="flex flex-wrap gap-x-5 text-sm">
            {DEMO_PAGES.map((p) => (
              <li key={p.href}>
                <Link
                  href={p.href}
                  className="flex min-h-8 items-center text-muted-foreground underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-primary pointer-coarse:min-h-11"
                >
                  {p.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </Section>
  );
}

/* --------------------------------------------------------------------- How it works */

const STEPS: { icon: LucideIcon; title: string; text: string; note: string }[] = [
  {
    icon: Cable,
    title: "Connect your cloud environment",
    text: "Register an application in your client's Azure tenant, give it the Reader role and enter its details. CloudLedger tests the access before it saves anything.",
    note: "Read-only from the first request. The secret is encrypted and never shown again.",
  },
  {
    icon: Radar,
    title: "Discover and synchronize",
    text: "The first synchronization finds subscriptions and resources, then reads costs, security, health and changes. After that it repeats on the schedule you set, or when you start it.",
    note: "Not live streaming: every source shows when it was last read and what is missing.",
  },
  {
    icon: SlidersHorizontal,
    title: "Monitor, analyze and prioritize",
    text: "Look at one client or at all of them. Set budgets, follow changes, give findings an owner in the Action Center and share a report.",
    note: "Microsoft's findings and your team's decisions stay side by side.",
  },
];

export function HowItWorks() {
  return (
    <Section id="how-it-works" titleId="how-title" tone="raised">
      <SectionHeading id="how-title" title="From first connection to a clear overview">
        You need an Azure tenant and someone who may assign the Reader role. Nothing is installed in
        the client&apos;s environment.
      </SectionHeading>
      <ol data-visual className="mt-14 grid gap-y-10 lg:grid-cols-3 lg:gap-x-10">
        {STEPS.map((s, i) => (
          <li
            key={s.title}
            className="relative grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-5 lg:block"
          >
            {/* The line to the next step, with a point travelling along it. */}
            {i < STEPS.length - 1 && (
              <span
                aria-hidden
                className="absolute top-14 bottom-[-2.5rem] left-7 w-px overflow-hidden bg-border lg:top-7 lg:right-[-2.5rem] lg:bottom-auto lg:left-14 lg:h-px lg:w-auto"
              >
                <span
                  className="absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-transparent to-primary opacity-0 motion-safe:animate-site-down lg:hidden"
                  style={{ animationDelay: `${i * 1.6}s` }}
                />
                <span
                  className="absolute inset-y-0 left-0 hidden w-16 bg-gradient-to-r from-transparent to-primary opacity-0 motion-safe:animate-site-across lg:block"
                  style={{ animationDelay: `${i * 1.6}s` }}
                />
              </span>
            )}
            <span className="relative flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-sm">
              <s.icon aria-hidden className="size-6" />
            </span>
            <div className="lg:mt-6">
              <h3 className="text-xl font-semibold tracking-tight">
                <span className="tabular mr-2 text-primary">{i + 1}.</span>
                {s.title}
              </h3>
              <p className="mt-2.5 leading-relaxed text-muted-foreground">{s.text}</p>
              <p className="mt-4 border-l-2 border-primary/50 pl-3.5 text-sm leading-relaxed">
                {s.note}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/* --------------------------------------------------------------------- Integrations */

const AZURE_SOURCES = [
  { area: "Inventory", names: "Resource Graph, Resource Manager" },
  { area: "Costs", names: "Cost Management" },
  { area: "Security", names: "Defender for Cloud, Secure Score" },
  { area: "Governance", names: "Azure Policy, role assignments, locks" },
  {
    area: "Operations",
    names: "Azure Monitor, Resource Health, Service Health, Backup, Update Manager",
  },
  { area: "Changes and advice", names: "Activity Log, change history, Azure Advisor" },
];

/**
 * Provider names in plain text on purpose: Microsoft, AWS and Google allow the names to describe
 * compatibility, but their logos only with written permission (docs/PUBLIC_SITE.md).
 */
export function Integrations() {
  return (
    <Section id="integrations" titleId="integrations-title">
      <SectionHeading id="integrations-title" title="One platform. A growing cloud ecosystem.">
        Connect your Azure environments today, with AWS and Google Cloud coming next.
      </SectionHeading>
      <div className="mt-14 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-5">
        <article className="overflow-hidden rounded-xl border border-sidebar-border bg-sidebar [--stage:var(--sidebar)] lg:row-span-2 dark:border-sidebar-primary/45">
          <div className="dark p-6 text-foreground sm:p-8">
            <ConnectionLine connected />
            <div className="mt-7 flex flex-wrap items-start justify-between gap-4">
              <h3 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">
                Microsoft Azure
              </h3>
              <span className="flex items-center gap-1.5 rounded-full bg-success px-3 py-1 text-sm font-medium text-[#0b1020]">
                <Check aria-hidden className="size-4" /> Available
              </span>
            </div>
            <p className="mt-3 max-w-xl leading-relaxed text-sidebar-foreground">
              Connect the tenants and subscriptions you look after, read-only. Every area names its
              Microsoft source and when it was last read.
            </p>
            <dl className="mt-8 grid gap-x-10 border-t border-white/15 sm:grid-cols-2">
              {AZURE_SOURCES.map((s) => (
                <div key={s.area} className="border-b border-white/15 py-4">
                  <dt className="text-sm font-medium text-white">{s.area}</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{s.names}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-6 text-sm leading-relaxed text-sidebar-foreground">
              Which data appears depends on the permissions you grant, the type of subscription and
              what Microsoft&apos;s APIs return for it. Missing data is shown as unavailable, never
              as zero.
            </p>
          </div>
        </article>
        {["Amazon Web Services", "Google Cloud"].map((name) => (
          <article
            key={name}
            className="flex flex-col rounded-xl border border-dashed border-muted-foreground/50 p-6 sm:p-8 lg:min-h-52"
          >
            <ConnectionLine />
            <span className="mt-auto w-fit rounded-full border border-muted-foreground/40 px-3 py-1 text-sm text-muted-foreground max-lg:mt-8">
              Coming soon
            </span>
            <h3 className="mt-3 text-2xl font-semibold tracking-tight">{name}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              Planned. It cannot be connected yet.
            </p>
          </article>
        ))}
      </div>
    </Section>
  );
}

/** Azure is connected and data flows; the planned providers are only drawn in outline. */
function ConnectionLine({ connected = false }: { connected?: boolean }) {
  return (
    <div aria-hidden data-visual className="flex items-center gap-2">
      <span
        className={cn(
          "flex size-12 shrink-0 items-center justify-center rounded-xl border",
          connected
            ? "border-white/20 bg-white/10 text-white"
            : "border-dashed border-muted-foreground/60 text-muted-foreground",
        )}
      >
        <Cloud className="size-6" />
      </span>
      {connected ? (
        <svg
          viewBox="0 0 100 24"
          preserveAspectRatio="none"
          className="h-6 min-w-0 flex-1 overflow-visible"
        >
          <FlowLine d="M0 12 L100 12" color="var(--sidebar-primary)" />
        </svg>
      ) : (
        <span className="flex-1 border-t-2 border-dashed border-muted-foreground/40" />
      )}
      <LogoMark className={cn("size-12 shrink-0", !connected && "opacity-35 grayscale")} />
    </div>
  );
}

/* ------------------------------------------------------------------------ Solutions */

const AUDIENCES: {
  id: string;
  icon: LucideIcon;
  title: string;
  text: string;
  href: string;
  link: string;
}[] = [
  {
    id: "managed-service-providers",
    icon: Building2,
    title: "Managed service providers",
    text: "See every customer tenant in one workspace and give each engineer only the clients they work for.",
    href: "/demo/clients",
    link: "See clients",
  },
  {
    id: "cloud-administrators",
    icon: Cloud,
    title: "Cloud administrators",
    text: "Find any resource by client, type or region, and open its health, costs and changes on one page.",
    href: "/demo/inventory",
    link: "See the inventory",
  },
  {
    id: "devops-teams",
    icon: Code2,
    title: "DevOps and platform teams",
    text: "Follow dependencies on the map and check what changed before an incident, without asking for portal access.",
    href: "/demo/map",
    link: "See the map",
  },
  {
    id: "it-consultants",
    icon: FileText,
    title: "IT consulting companies",
    text: "Walk into a client review with a printable report built from the last synchronization.",
    href: "/demo/reports",
    link: "See reports",
  },
  {
    id: "finops-teams",
    icon: Wallet,
    title: "FinOps teams",
    text: "Follow actual cost per client, project and service in its own currency, and get told when a budget is reached.",
    href: "/demo/costs",
    link: "See costs",
  },
  {
    id: "security-teams",
    icon: ShieldCheck,
    title: "Security and governance teams",
    text: "Work through Defender findings and Azure Policy states across tenants, each with an owner and a status.",
    href: "/demo/security",
    link: "See security",
  },
];

export function Solutions() {
  return (
    <Section titleId="solutions-title" tone="raised">
      <SectionHeading id="solutions-title" title="Made for people who run other people's clouds">
        The same data, looked at from six kinds of work. Each link opens that view in the demo.
      </SectionHeading>
      <ul className="mt-14 grid gap-x-10 border-t sm:grid-cols-2 lg:grid-cols-3">
        {AUDIENCES.map((a) => (
          <li key={a.id} id={a.id} className="flex flex-col border-b py-8">
            <a.icon aria-hidden className="size-6 text-primary" />
            <h3 className="mt-4 text-lg font-semibold tracking-tight">{a.title}</h3>
            <p className="mt-2 mb-4 leading-relaxed text-muted-foreground">{a.text}</p>
            <Link
              href={a.href}
              className="group mt-auto flex min-h-8 w-fit items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline pointer-coarse:min-h-11"
            >
              {a.link}
              <ArrowRight
                aria-hidden
                className="size-4 transition-transform motion-safe:group-hover:translate-x-0.5"
              />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/* ------------------------------------------------------------------------- Security */

const PRACTICES = [
  {
    title: "Encrypted credentials",
    text: "Cloud credentials are stored with AES-256-GCM encryption, out of reach of the application's data API.",
  },
  {
    title: "Isolation enforced by the database",
    text: "The database checks organization, role and client on every request, not only the screens.",
  },
  {
    title: "Roles and client scope",
    text: "Six roles, and members who can be limited to the clients they work for.",
  },
  {
    title: "Two-step verification",
    text: "Real cloud data opens only after an authenticator code. Sessions end after seven days at the latest.",
  },
  {
    title: "Audit history",
    text: "Changes to connections, credentials, members, settings and exports are recorded with person and time.",
  },
  {
    title: "Least privilege",
    text: "The Reader role is enough to start. CloudLedger never asks for Contributor or Owner.",
  },
];

export function SecurityPreview() {
  return (
    <Section id="security" titleId="security-title" tone="dark">
      <div className="grid items-start gap-x-16 gap-y-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <h2
            id="security-title"
            className="text-[clamp(2.25rem,1.5rem+2.8vw,3.75rem)] leading-[1.05] font-semibold tracking-[-0.03em] text-white"
          >
            <span className="block">Your cloud.</span> <span className="block">Your data.</span>{" "}
            <span className="block text-sidebar-primary">Your control.</span>
          </h2>
          <p className="mt-6 max-w-md text-lg leading-relaxed text-sidebar-foreground">
            Access to a client&apos;s tenant is a matter of trust. CloudLedger is built so that it
            can look, and nothing else.
          </p>
          <AccessTable className="mt-10" />
        </div>
        <div>
          <dl className="grid border-t border-white/15 sm:grid-cols-2 sm:gap-x-10">
            {PRACTICES.map((p) => (
              <div key={p.title} className="border-b border-white/15 py-6">
                <dt className="font-medium text-white">{p.title}</dt>
                <dd className="mt-2 text-[15px] leading-relaxed text-sidebar-foreground">
                  {p.text}
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
            <Button
              asChild
              className="h-12 bg-white px-6 text-base text-[#0f1729] hover:bg-white/90"
            >
              <Link href={TRUST_PATH}>
                Visit Security & Trust <ArrowRight aria-hidden />
              </Link>
            </Button>
            <p className="max-w-xs text-sm text-muted-foreground">
              Including what we do not claim: CloudLedger holds no security certification.
            </p>
          </div>
        </div>
      </div>
    </Section>
  );
}

const VERBS = [
  { verb: "Read", what: "configuration, costs, findings, health", allowed: true },
  { verb: "Create", what: "resources", allowed: false },
  { verb: "Change", what: "settings, tags or access", allowed: false },
  { verb: "Delete", what: "anything", allowed: false },
];

/** What CloudLedger can do in a connected tenant. */
export function AccessTable({ className }: { className?: string }) {
  return (
    <div className={className}>
      <p id="access-title" className="pb-3 text-sm text-sidebar-foreground">
        What CloudLedger can do in a connected Azure tenant
      </p>
      <div className="overflow-hidden rounded-xl border border-white/15 bg-[color-mix(in_oklab,var(--stage)_93%,white)]">
        <table aria-labelledby="access-title" className="w-full text-left text-sm text-white">
          <thead className="sr-only">
            <tr>
              <th scope="col">Action</th>
              <th scope="col">Possible</th>
            </tr>
          </thead>
          <tbody>
            {VERBS.map((v) => (
              <tr key={v.verb} className="border-b border-white/12 last:border-0">
                <th scope="row" className="px-4 py-3.5 font-normal">
                  <span className="font-medium">{v.verb}</span>{" "}
                  <span className="text-muted-foreground">{v.what}</span>
                </th>
                <td className="w-20 px-4 py-3.5">
                  <span
                    className={cn(
                      "flex items-center justify-end gap-1.5 font-medium",
                      v.allowed ? "text-success" : "text-muted-foreground",
                    )}
                  >
                    {v.allowed ? (
                      <Check aria-hidden className="size-4" />
                    ) : (
                      <X aria-hidden className="size-4" />
                    )}
                    {v.allowed ? "Yes" : "No"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------------- Final call */

export function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="border-t bg-surface">
      <Container className="py-16 sm:py-20">
        <div className="relative isolate overflow-hidden rounded-2xl bg-[#3346d3] px-6 py-14 text-white sm:px-12 sm:py-20 lg:px-16">
          <CtaRings />
          <h2
            id="cta-title"
            className="max-w-[12ch] text-[clamp(2.25rem,1.5rem+3.2vw,4rem)] leading-[1.04] font-semibold tracking-[-0.03em]"
          >
            See your cloud differently.
          </h2>
          <p className="mt-5 max-w-md text-lg leading-relaxed text-white/90">
            Open the demo and look around. It uses synthetic data and needs neither an account nor
            cloud credentials.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Button
              asChild
              className="h-12 bg-white px-6 text-base text-[#23309a] hover:bg-white/90"
            >
              <Link href="/demo">
                Explore Live Demo <ArrowRight aria-hidden />
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="h-12 border-white/50 bg-transparent px-6 text-base text-white hover:bg-white/10 hover:text-white"
            >
              <Link href="/signup">Create Account</Link>
            </Button>
          </div>
        </div>
      </Container>
    </section>
  );
}

/** Client tenants on their orbits around one center. */
function CtaRings() {
  return (
    <svg
      aria-hidden
      data-visual
      viewBox="0 0 400 400"
      className="absolute top-1/2 -right-24 -z-10 hidden size-[30rem] -translate-y-1/2 md:block lg:right-0"
    >
      {[70, 120, 170].map((r, i) => (
        <g key={r}>
          <circle cx="200" cy="200" r={r} fill="none" stroke="white" strokeOpacity="0.28" />
          <g
            className="origin-center motion-safe:animate-[spin_40s_linear_infinite]"
            style={{
              animationDuration: `${36 + i * 18}s`,
              animationDirection: i % 2 ? "reverse" : "normal",
            }}
          >
            <circle cx={200 + r} cy="200" r="7" fill="white" />
            <circle cx={200 - r * 0.5} cy={200 + r * 0.866} r="4.5" fill="#b9c4ff" />
          </g>
        </g>
      ))}
      <circle cx="200" cy="200" r="30" fill="white" />
      <path
        d="M187.5 208.5a9 9 0 0 1 1.8-17.8 12 12 0 0 1 22.8 2.6 7.6 7.6 0 0 1-.6 15.2Z"
        fill="none"
        stroke="#3346d3"
        strokeWidth="3.6"
        strokeLinejoin="round"
      />
      <path d="M192 201.5h16" stroke="#3346d3" strokeWidth="3.6" strokeLinecap="round" />
    </svg>
  );
}
