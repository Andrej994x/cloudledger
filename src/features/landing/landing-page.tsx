import {
  Activity,
  ArrowRight,
  BarChart3,
  Bell,
  Building2,
  Cable,
  ClipboardList,
  Cloud,
  Code2,
  FileText,
  GitBranch,
  Github,
  History,
  KeyRound,
  Layers,
  Lightbulb,
  Lock,
  Menu,
  Network,
  Radar,
  ScrollText,
  Server,
  ShieldCheck,
  Tags,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Logo } from "@/components/shared/logo";
import { Button } from "@/components/ui/button";
import { SOURCE_CODE_URL } from "@/lib/env/public";
import { cn } from "@/lib/utils";

/**
 * Public marketing page. Server-rendered and static; the only client components are the theme
 * toggle and the buttons. Screenshots come from the public demo (synthetic data) and are
 * regenerated with `pnpm screenshots`.
 */

const DOCS = `${SOURCE_CODE_URL}/tree/main/docs`;
const doc = (name: string) => `${SOURCE_CODE_URL}/blob/main/docs/${name}`;

const NAV = [
  { href: "#features", label: "Features" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#security", label: "Security" },
  { href: "#providers", label: "Providers" },
] as const;

function Shot({
  name,
  alt,
  priority,
  className,
}: {
  name: string;
  alt: string;
  priority?: boolean;
  className?: string;
}) {
  const common = {
    width: 2880,
    height: 1800,
    sizes: "(min-width: 1280px) 1120px, 100vw",
    className: "h-auto w-full",
    priority,
  };
  return (
    <figure
      className={cn(
        "overflow-hidden rounded-xl border bg-card shadow-[0_24px_60px_-24px_rgb(15_23_42/0.35)]",
        className,
      )}
    >
      <div aria-hidden className="flex items-center gap-1.5 border-b bg-muted/60 px-3 py-2">
        <span className="size-2.5 rounded-full bg-border" />
        <span className="size-2.5 rounded-full bg-border" />
        <span className="size-2.5 rounded-full bg-border" />
      </div>
      <Image
        src={`/screenshots/${name}-light.jpg`}
        alt={alt}
        {...common}
        className={cn(common.className, "dark:hidden")}
      />
      <Image
        src={`/screenshots/${name}-dark.jpg`}
        alt={alt}
        {...common}
        className={cn(common.className, "hidden dark:block")}
      />
    </figure>
  );
}

function SectionHeading({
  eyebrow,
  title,
  children,
  id,
}: {
  eyebrow: string;
  title: string;
  children?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-sm font-medium text-primary">{eyebrow}</p>
      <h2 id={id} className="mt-2 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
        {title}
      </h2>
      {children && <p className="mt-4 text-pretty text-muted-foreground">{children}</p>}
    </div>
  );
}

function Header() {
  return (
    <header
      data-sticky-header
      className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70"
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <Link href="/" aria-label="CloudLedger home" className="shrink-0">
          <Logo />
        </Link>
        <nav aria-label="Primary" className="hidden flex-1 items-center gap-1 lg:flex">
          {NAV.map((n) => (
            <a
              key={n.href}
              href={n.href}
              className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
            >
              {n.label}
            </a>
          ))}
          <a
            href={SOURCE_CODE_URL}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <Github aria-hidden className="size-4" /> GitHub
          </a>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <ThemeToggle />
          <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild size="sm" className="hidden sm:inline-flex">
            <Link href="/demo">Explore Live Demo</Link>
          </Button>
          {/* Mobile navigation without client JavaScript. */}
          <details className="group relative lg:hidden">
            <summary
              aria-label="Open menu"
              className="flex size-9 cursor-pointer list-none items-center justify-center rounded-md border pointer-coarse:size-11 [&::-webkit-details-marker]:hidden"
            >
              <Menu aria-hidden className="size-4" />
            </summary>
            <nav
              aria-label="Mobile"
              className="absolute right-0 mt-2 grid max-h-[calc(100dvh-5rem)] w-56 gap-1 overflow-y-auto rounded-lg border bg-popover p-2 shadow-lg"
            >
              {NAV.map((n) => (
                <a
                  key={n.href}
                  href={n.href}
                  className="rounded-md px-3 py-2 text-sm hover:bg-muted pointer-coarse:py-3"
                >
                  {n.label}
                </a>
              ))}
              <a
                href={SOURCE_CODE_URL}
                className="rounded-md px-3 py-2 text-sm hover:bg-muted pointer-coarse:py-3"
              >
                GitHub
              </a>
              <Link
                href="/login"
                className="rounded-md px-3 py-2 text-sm hover:bg-muted pointer-coarse:py-3"
              >
                Sign in
              </Link>
              <Link
                href="/demo"
                className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground pointer-coarse:py-3"
              >
                Explore Live Demo
              </Link>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden">
      <div
        aria-hidden
        className="absolute inset-x-0 top-0 -z-10 h-[520px] bg-[radial-gradient(60%_60%_at_50%_0%,color-mix(in_oklab,var(--primary)_14%,transparent),transparent)]"
      />
      <div className="mx-auto max-w-6xl px-4 pt-16 pb-12 text-center sm:px-6 sm:pt-24">
        <p className="mx-auto inline-flex items-center gap-2 rounded-full border bg-background px-3 py-1 text-xs text-muted-foreground">
          <ShieldCheck aria-hidden className="size-3.5 text-success" /> Read-only by design · Open
          source (MIT)
        </p>
        <h1
          id="hero-title"
          className="mx-auto mt-6 max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl"
        >
          Your entire cloud estate. One clear view.
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-lg text-pretty text-muted-foreground">
          Manage cloud infrastructure, costs, security and operational insights across multiple
          clients from one unified platform.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild size="lg">
            <Link href="/demo">
              Explore Live Demo <ArrowRight aria-hidden />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/signup">Get Started</Link>
          </Button>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          No registration required to explore the demo.
        </p>
      </div>
      <div className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
        <Shot
          name="dashboard"
          priority
          alt="CloudLedger dashboard with spend this month, Azure Advisor recommendations, Microsoft Secure Score, daily spend chart and spend by client — synthetic demo data"
        />
      </div>
    </section>
  );
}

function Problem() {
  const pains = [
    {
      icon: Layers,
      title: "One portal per client",
      text: "Every tenant means another sign-in, another portal tab and another way of finding the same information.",
    },
    {
      icon: ScrollText,
      title: "Signals scattered across tools",
      text: "Costs live in Cost Management, posture in Defender, health in Monitor and advice in Advisor.",
    },
    {
      icon: ClipboardList,
      title: "No consolidated overview",
      text: "Answering “what changed, what costs too much, what is at risk?” across clients takes hours.",
    },
  ];
  return (
    <section aria-labelledby="problem-title" className="border-y bg-muted/30 py-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="The problem"
          title="Managing many tenants shouldn't mean many portals"
          id="problem-title"
        >
          CloudLedger brings infrastructure, costs, security and recommendations together, per
          client and across all of them.
        </SectionHeading>
        <ul className="mt-12 grid gap-6 md:grid-cols-3">
          {pains.map((p) => (
            <li key={p.title} className="rounded-xl border bg-card p-6">
              <p.icon aria-hidden className="size-5 text-primary" />
              <h3 className="mt-4 font-semibold">{p.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{p.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const SHOWCASE: { shot: string; title: string; text: string; points: string[]; alt: string }[] = [
  {
    shot: "inventory",
    title: "Every resource, every client, one inventory",
    text: "Search and filter thousands of resources by client, subscription, type, region, tags, project and environment.",
    points: [
      "Saved views and CSV export",
      "Automatic project and environment classification",
      "Resource detail with costs, metrics, changes and findings",
    ],
    alt: "Resource inventory table filtered across clients with type, region, project, environment and health columns — synthetic data",
  },
  {
    shot: "costs",
    title: "FinOps without spreadsheet gymnastics",
    text: "Actual daily costs from Cost Management and budgets with threshold alerts.",
    points: [
      "Breakdowns by client, service, project and environment",
      "Currencies are never mixed or silently converted",
      "Budget alerts at 50 / 80 / 100 %",
    ],
    alt: "Cost analysis with daily spend chart and breakdown by service — synthetic data",
  },
  {
    shot: "security",
    title: "Microsoft security, organized",
    text: "Microsoft Defender for Cloud assessments and Microsoft Secure Score, attributed and unchanged, with your team's workflow beside them.",
    points: [
      "Secure Score per subscription, as Microsoft reports it",
      "Acknowledge, assign and track findings",
      "Microsoft's state shown beside your status, never overwriting it",
    ],
    alt: "Microsoft security page with Defender for Cloud findings by severity and Secure Score — synthetic data",
  },
  {
    shot: "recommendations",
    title: "Azure Advisor, organized",
    text: "Azure Advisor recommendations with Microsoft's impact, category and text, organized per client and tracked by your team.",
    points: [
      "Each Advisor savings estimate shown individually, exactly as returned",
      "Action Center for owners and due dates",
      "Every status change is audited",
    ],
    alt: "Azure Advisor recommendations list with impact, category and individual savings estimates — synthetic data",
  },
];

const FEATURES: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Building2,
    title: "Multi-client management",
    text: "Clients, per-client access and six roles from Owner to Viewer.",
  },
  {
    icon: Cloud,
    title: "Multi-cloud architecture",
    text: "A provider abstraction with Azure implemented first.",
  },
  {
    icon: Server,
    title: "Resource inventory",
    text: "Normalized resources with tags, SKUs, health and relationships.",
  },
  {
    icon: Network,
    title: "Infrastructure maps",
    text: "Verified and inferred dependencies, layered and searchable.",
  },
  {
    icon: Wallet,
    title: "FinOps and budgets",
    text: "Actual costs per currency and budgets with threshold alerts.",
  },
  {
    icon: ShieldCheck,
    title: "Microsoft security",
    text: "Defender for Cloud assessments and Secure Score.",
  },
  {
    icon: Activity,
    title: "Operational monitoring",
    text: "Resource Health, metrics and stale-data detection.",
  },
  {
    icon: History,
    title: "Change tracking",
    text: "Created, deleted and changed resources with field-level diffs.",
  },
  {
    icon: Lightbulb,
    title: "Recommendations",
    text: "Cost, reliability, security and governance actions.",
  },
  {
    icon: Tags,
    title: "Governance",
    text: "Required tags, allowed regions and budget coverage policies.",
  },
  {
    icon: FileText,
    title: "Management reports",
    text: "Printable executive summaries and CSV exports.",
  },
  {
    icon: Bell,
    title: "Notifications",
    text: "In-app and email alerts for budgets, findings and failed syncs.",
  },
];

function Features() {
  return (
    <section aria-labelledby="features-title" id="features" className="py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="Features"
          title="Everything an MSP needs to run cloud estates"
          id="features-title"
        />
        <div className="mt-16 grid gap-24">
          {SHOWCASE.map((s, i) => (
            <article key={s.shot} className="grid items-center gap-10 lg:grid-cols-5">
              <div className={cn("lg:col-span-2", i % 2 === 1 && "lg:order-2")}>
                <h3 className="text-2xl font-semibold tracking-tight">{s.title}</h3>
                <p className="mt-3 text-muted-foreground">{s.text}</p>
                <ul className="mt-5 grid gap-2 text-sm">
                  {s.points.map((p) => (
                    <li key={p} className="flex gap-2">
                      <span
                        aria-hidden
                        className="mt-2 size-1.5 shrink-0 rounded-full bg-primary"
                      />
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
              <Shot name={s.shot} alt={s.alt} className="lg:col-span-3" />
            </article>
          ))}
        </div>
        <ul className="mt-24 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f) => (
            <li key={f.title} className="bg-card p-5">
              <f.icon aria-hidden className="size-5 text-primary" />
              <h3 className="mt-3 text-sm font-semibold">{f.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{f.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function HowItWorks() {
  const steps = [
    {
      icon: Cable,
      title: "Connect your cloud environment",
      text: "Add a client and connect its Azure tenant with a read-only service principal or administrator consent.",
    },
    {
      icon: Radar,
      title: "Discover and synchronize",
      text: "CloudLedger inventories subscriptions and resources, then keeps costs, health, Microsoft security and Advisor data and changes up to date.",
    },
    {
      icon: BarChart3,
      title: "Monitor, analyze and prioritize",
      text: "Dashboards, maps, budgets and a ranked Action Center show what needs attention first.",
    },
  ];
  return (
    <section aria-labelledby="how-title" id="how-it-works" className="border-y bg-muted/30 py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="How it works"
          title="From connection to clarity in three steps"
          id="how-title"
        />
        <ol className="mt-12 grid gap-6 md:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.title} className="relative rounded-xl border bg-card p-6">
              <span className="absolute top-6 right-6 text-sm font-medium text-muted-foreground tabular-nums">
                0{i + 1}
              </span>
              <s.icon aria-hidden className="size-5 text-primary" />
              <h3 className="mt-4 font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function MapShowcase() {
  return (
    <section aria-labelledby="map-title" className="py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="Infrastructure maps"
          title="See how everything connects"
          id="map-title"
        >
          Virtual networks, subnets, private endpoints, apps, databases and identities, laid out by
          layer. Solid lines come from provider configuration; dashed lines are inferred and
          labelled as such.
        </SectionHeading>
        <Shot
          name="map"
          className="mt-12"
          alt="Infrastructure map showing networking, compute, data, identity and monitoring layers with dependency lines — synthetic data"
        />
        <p className="mt-6 text-center">
          <Button asChild variant="outline">
            <Link href="/demo/map">
              Open the interactive map <ArrowRight aria-hidden />
            </Link>
          </Button>
        </p>
      </div>
    </section>
  );
}

function Security() {
  const items: { icon: LucideIcon; title: string; text: string }[] = [
    {
      icon: Lock,
      title: "Read-only cloud access",
      text: "The Azure client only sends GET requests and two documented query endpoints. Write operations are refused in code before any network call.",
    },
    {
      icon: KeyRound,
      title: "Least-privilege permissions",
      text: "Reader is all CloudLedger needs; Cost Management Reader is optional where cost data needs it. The wizard never asks for Contributor or Owner.",
    },
    {
      icon: ShieldCheck,
      title: "Encrypted credentials",
      text: "Client secrets are encrypted with AES-256-GCM using versioned keys, stored outside the API schema and never shown again.",
    },
    {
      icon: Layers,
      title: "Tenant isolation",
      text: "PostgreSQL row-level security on every table, verified by an automated cross-tenant test suite.",
    },
    {
      icon: Users,
      title: "Role-based access",
      text: "Six roles with explicit permissions, optionally limited to specific clients.",
    },
    {
      icon: ScrollText,
      title: "Audit logging",
      text: "Connections, credentials, membership, settings and exports are recorded with actor and time.",
    },
  ];
  return (
    <section aria-labelledby="security-title" id="security" className="border-y bg-muted/30 py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="Security"
          title="Built to be trusted with client tenants"
          id="security-title"
        >
          Design choices you can verify in the source code — not certifications we don&apos;t have.
        </SectionHeading>
        <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((s) => (
            <li key={s.title} className="rounded-xl border bg-card p-6">
              <s.icon aria-hidden className="size-5 text-success" />
              <h3 className="mt-4 font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{s.text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-8 text-center text-sm">
          <a
            className="font-medium text-primary underline-offset-4 hover:underline"
            href={doc("SECURITY.md")}
          >
            Read the security model and threat analysis →
          </a>
        </p>
      </div>
    </section>
  );
}

function Audience() {
  const who = [
    {
      title: "Managed service providers",
      text: "One view across every customer tenant, with per-client access for your team.",
    },
    {
      title: "Cloud administrators",
      text: "Inventory, health and changes without hopping between subscriptions.",
    },
    {
      title: "DevOps teams",
      text: "Dependency maps, stale resources and configuration drift at a glance.",
    },
    {
      title: "IT consulting companies",
      text: "Fast estate assessments and printable reports for client reviews.",
    },
    {
      title: "FinOps teams",
      text: "Actual costs, budgets and Azure Advisor recommendations per project.",
    },
    {
      title: "Security teams",
      text: "Microsoft security findings and workflow tracking across tenants.",
    },
  ];
  return (
    <section aria-labelledby="audience-title" className="py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="Who it's for"
          title="Made for the people who keep clouds running"
          id="audience-title"
        />
        <ul className="mt-12 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {who.map((w) => (
            <li key={w.title} className="border-l-2 border-primary/40 pl-4">
              <h3 className="font-semibold">{w.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{w.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const PROVIDERS = [
  {
    name: "Microsoft Azure",
    status: "Implemented",
    note: "Subject to live validation",
    ready: true,
  },
  {
    name: "Amazon Web Services",
    status: "Planned",
    note: "Provider interface ready",
    ready: false,
  },
  { name: "Google Cloud", status: "Planned", note: "Provider interface ready", ready: false },
  { name: "DigitalOcean", status: "Planned", note: "Provider interface ready", ready: false },
  { name: "Hetzner Cloud", status: "Planned", note: "Provider interface ready", ready: false },
] as const;

function Providers() {
  return (
    <section
      aria-labelledby="providers-title"
      id="providers"
      className="border-y bg-muted/30 py-24"
    >
      <div className="mx-auto max-w-4xl px-4 sm:px-6">
        <SectionHeading
          eyebrow="Supported providers"
          title="Azure today. Built for multi-cloud."
          id="providers-title"
        >
          Every provider plugs into the same normalized model, so new clouds add data — not new
          screens.
        </SectionHeading>
        <ul className="mt-12 divide-y overflow-hidden rounded-xl border bg-card">
          {PROVIDERS.map((p) => (
            <li
              key={p.name}
              className="flex flex-wrap items-center justify-between gap-2 px-5 py-4"
            >
              <span className="font-medium">{p.name}</span>
              <span className="flex items-center gap-3 text-sm">
                <span className="text-muted-foreground">{p.note}</span>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-xs font-medium",
                    p.ready ? "bg-success-soft text-success" : "bg-muted text-muted-foreground",
                  )}
                >
                  {p.status}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Engineering() {
  const stack = [
    "Next.js App Router",
    "React",
    "TypeScript (strict)",
    "Supabase PostgreSQL",
    "Row-level security",
    "Microsoft Azure APIs",
    "Provider abstraction",
    "Vitest + Playwright",
    "GitHub Actions",
  ];
  return (
    <section aria-labelledby="eng-title" className="py-24">
      <div className="mx-auto grid max-w-6xl gap-12 px-4 sm:px-6 lg:grid-cols-2">
        <div>
          <p className="text-sm font-medium text-primary">Open source & engineering</p>
          <h2 id="eng-title" className="mt-2 text-3xl font-semibold tracking-tight">
            Read the code behind every claim
          </h2>
          <p className="mt-4 text-muted-foreground">
            CloudLedger is MIT-licensed. The multi-tenant data model, the authorization rules and
            the read-only Azure client are all in the repository, together with the tests that check
            them.
          </p>
          <ul className="mt-6 flex flex-wrap gap-2">
            {stack.map((s) => (
              <li key={s} className="rounded-full border px-3 py-1 text-xs">
                {s}
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild variant="outline">
              <a href={SOURCE_CODE_URL}>
                <Github aria-hidden /> Source code
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={DOCS}>
                <FileText aria-hidden /> Documentation
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={doc("ARCHITECTURE.md")}>
                <GitBranch aria-hidden /> Architecture
              </a>
            </Button>
          </div>
        </div>
        <dl className="grid gap-px self-start overflow-hidden rounded-xl border bg-border sm:grid-cols-2">
          {[
            [
              "Multi-tenant by construction",
              "Organizations, clients and roles enforced in PostgreSQL, not only in the UI.",
            ],
            [
              "Provider abstraction",
              "Azure documents are normalized into one resource, cost and finding model.",
            ],
            [
              "Resilient sync engine",
              "Per-capability results, retries with back-off and no fabricated data.",
            ],
            [
              "Tested end to end",
              "Unit, database integration and browser tests run on every pull request.",
            ],
          ].map(([t, d]) => (
            <div key={t} className="bg-card p-5">
              <dt className="flex items-center gap-2 text-sm font-semibold">
                <Code2 aria-hidden className="size-4 text-primary" /> {t}
              </dt>
              <dd className="mt-1 text-sm text-muted-foreground">{d}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="px-4 pb-24 sm:px-6">
      <div className="mx-auto max-w-5xl rounded-2xl bg-primary px-6 py-14 text-center text-primary-foreground sm:px-12">
        <h2 id="cta-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">
          Explore CloudLedger
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-primary-foreground/85">
          The demo runs entirely in your browser on synthetic data. No account, no cloud
          credentials.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild size="lg" variant="secondary">
            <Link href="/demo">Explore Live Demo</Link>
          </Button>
          <Button
            asChild
            size="lg"
            variant="outline"
            className="border-primary-foreground/40 bg-transparent text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground"
          >
            <Link href="/signup">Create Account</Link>
          </Button>
          <Button
            asChild
            size="lg"
            variant="ghost"
            className="text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground"
          >
            <a href={SOURCE_CODE_URL}>
              <Github aria-hidden /> View Source Code
            </a>
          </Button>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  const cols: { title: string; links: { href: string; label: string }[] }[] = [
    {
      title: "Product",
      links: [
        { href: "#features", label: "Features" },
        { href: "#how-it-works", label: "How it works" },
        { href: "/demo", label: "Live demo" },
        { href: "/login", label: "Sign in" },
      ],
    },
    {
      title: "Resources",
      links: [
        { href: DOCS, label: "Documentation" },
        { href: doc("ARCHITECTURE.md"), label: "Architecture" },
        { href: SOURCE_CODE_URL, label: "GitHub" },
      ],
    },
    {
      title: "Trust",
      links: [
        { href: doc("SECURITY.md"), label: "Security" },
        { href: doc("PRIVACY.md"), label: "Privacy" },
        { href: "#providers", label: "Provider status" },
      ],
    },
  ];
  return (
    <footer className="border-t">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-4">
        <div>
          <Logo />
          <p className="mt-3 text-sm text-muted-foreground">
            Read-only, multi-client cloud intelligence. Azure implemented; AWS, Google Cloud,
            DigitalOcean and Hetzner planned.
          </p>
        </div>
        {cols.map((c) => (
          <nav key={c.title} aria-label={c.title}>
            <h2 className="text-sm font-semibold">{c.title}</h2>
            <ul className="mt-3 grid gap-2 text-sm">
              {c.links.map((l) => (
                <li key={l.label}>
                  <a href={l.href} className="text-muted-foreground hover:text-foreground">
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t">
        <p className="mx-auto max-w-6xl px-4 py-6 text-xs text-muted-foreground sm:px-6">
          © {new Date().getFullYear()} CloudLedger contributors · Released under the MIT License ·
          Microsoft Azure is a trademark of Microsoft Corporation; CloudLedger is not affiliated
          with Microsoft.
        </p>
      </div>
    </footer>
  );
}

export function LandingPage() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <Header />
      <main id="main">
        <Hero />
        <Problem />
        <Features />
        <HowItWorks />
        <MapShowcase />
        <Security />
        <Audience />
        <Providers />
        <Engineering />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
