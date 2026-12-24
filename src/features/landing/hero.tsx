import {
  Activity,
  ArrowRight,
  Cloud,
  Eye,
  History,
  Server,
  ShieldCheck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { MotionToggle } from "./motion-toggle";
import { FlowLine, Section } from "./parts";

const PROMISES = [
  { icon: Eye, text: "Read-only access" },
  { icon: ShieldCheck, text: "Secure by design" },
  { icon: Users, text: "Built for many clients" },
] as const;

export function Hero() {
  return (
    <Section
      titleId="hero-title"
      tone="dark"
      className="grid items-center gap-x-10 gap-y-14 py-14 sm:py-16 lg:min-h-[min(calc(100dvh-4rem),54rem)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:py-16 xl:gap-x-16 compact:py-8"
    >
      <div>
        <h1
          id="hero-title"
          className="text-[clamp(2.75rem,1.75rem+4.4vw,5.25rem)] leading-[1.02] font-semibold tracking-[-0.035em] [overflow-wrap:normal] text-white lg:text-[clamp(3.25rem,4.7vw,5.5rem)] compact:text-[clamp(3rem,4.2vw,4rem)]"
        >
          <span className="block">Your cloud.</span> <span className="block">Connected.</span>{" "}
          <span className="block text-sidebar-primary">Understood.</span>
        </h1>
        <p className="mt-6 max-w-lg text-lg leading-relaxed text-pretty text-sidebar-foreground compact:mt-4 compact:text-base">
          One read-only platform for the infrastructure, costs, security and operations of every
          client you look after.
        </p>
        <div data-hero-actions className="mt-8 flex flex-wrap gap-3 compact:mt-6">
          <Button
            asChild
            className="h-12 bg-white px-5 text-base text-[#0f1729] hover:bg-white/90 sm:px-6"
          >
            <Link href="/demo">
              Explore Live Demo <ArrowRight aria-hidden />
            </Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="h-12 border-white/25 bg-transparent px-5 text-base text-white hover:bg-white/10 hover:text-white sm:px-6"
          >
            <Link href="/signup">Get Started</Link>
          </Button>
        </div>
        <p className="mt-4 text-sm text-sidebar-foreground compact:mt-3">
          The demo needs no registration. It runs on synthetic data.
        </p>
        <ul className="mt-10 flex flex-wrap gap-x-6 gap-y-3 border-t border-white/15 pt-5 text-sm text-white compact:mt-6 compact:pt-4">
          {PROMISES.map((p) => (
            <li key={p.text} className="flex items-center gap-2">
              <p.icon aria-hidden className="size-4 text-chart-3" />
              {p.text}
            </li>
          ))}
        </ul>
      </div>
      <HeroStage />
    </Section>
  );
}

/** Names of the synthetic demo; the color follows a client from its tenant into the ledger. */
const CLIENTS = [
  { name: "Northstar", color: "var(--sidebar-primary)" },
  { name: "Meridian", color: "var(--chart-3)" },
  { name: "Horizon", color: "var(--chart-4)" },
] as const;

const ENTRIES: {
  client: 0 | 1 | 2;
  icon: LucideIcon;
  area: string;
  value: string;
  source: string;
}[] = [
  {
    client: 0,
    icon: Server,
    area: "Infrastructure",
    value: "412 resources",
    source: "Resource Graph",
  },
  {
    client: 1,
    icon: Wallet,
    area: "Costs and budgets",
    value: "€12,480",
    source: "Cost Management",
  },
  { client: 2, icon: ShieldCheck, area: "Security", value: "38 / 58", source: "Secure Score" },
  { client: 0, icon: Activity, area: "Monitoring", value: "2 alerts", source: "Azure Monitor" },
  { client: 1, icon: History, area: "Changes", value: "17 today", source: "Activity Log" },
];

/** From each tenant to the hub, and from the hub to the ledger, in percent of the space between. */
const ACROSS = ["M0 16.7 C35 16.7 25 50 50 50", "M0 50 L50 50", "M0 83.3 C35 83.3 25 50 50 50"];
const DOWN = ["M16.7 0 C16.7 35 50 25 50 50", "M50 0 L50 50", "M83.3 0 C83.3 35 50 25 50 50"];

/**
 * Client tenants flow through CloudLedger into one ledger. Side by side when there is room for
 * it, otherwise the same scene from top to bottom. Every part is a grid cell, so nothing can
 * cover anything else at any size.
 */
function HeroStage() {
  return (
    <figure data-visual className="@container min-w-0">
      <div
        aria-hidden
        className="grid @[35rem]:grid-cols-[minmax(0,8.5rem)_minmax(7rem,1fr)_minmax(0,21.5rem)]"
      >
        <ul className="grid grid-cols-3 gap-2 @[35rem]:auto-rows-fr @[35rem]:grid-cols-1 @[35rem]:gap-0">
          {CLIENTS.map((c, i) => (
            <li key={c.name} className="flex min-w-0 items-center">
              <div
                className="w-full rounded-lg border border-white/12 bg-[color-mix(in_oklab,var(--stage)_90%,white)] p-2 shadow-lg shadow-black/25 [--auth-float:5px] motion-safe:animate-auth-float @[21rem]:p-2.5 @[35rem]:p-3"
                style={{ animationDelay: `${-i * 2.3}s` }}
              >
                <p className="flex items-center gap-1.5 text-xs font-medium text-white @[21rem]:text-[13px] @[35rem]:text-sm">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: c.color, boxShadow: `0 0 10px ${c.color}` }}
                  />
                  <span className="truncate">{c.name}</span>
                </p>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Cloud className="hidden size-3.5 shrink-0 @[35rem]:block" />
                  <span className="truncate">
                    Azure<span className="hidden @[35rem]:inline"> tenant</span>
                  </span>
                </p>
              </div>
            </li>
          ))}
        </ul>

        <div className="relative h-36 @[35rem]:h-auto">
          <Lines paths={ACROSS} trunk="M50 50 L100 50" className="hidden @[35rem]:block" />
          <Lines paths={DOWN} trunk="M50 50 L50 100" className="@[35rem]:hidden" />
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
            <span className="absolute -inset-10 rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--primary)_70%,transparent),transparent)] motion-safe:animate-auth-glow" />
            <span className="absolute inset-0 rounded-2xl border border-sidebar-primary/60 motion-safe:animate-auth-pulse" />
            <svg viewBox="0 0 32 32" className="relative size-14 drop-shadow-lg @[46rem]:size-16">
              <rect width="32" height="32" rx="8" fill="#3346d3" />
              <path
                d="M9.5 20.5a4.5 4.5 0 0 1 .9-8.9 6 6 0 0 1 11.4 1.3 3.8 3.8 0 0 1-.3 7.6Z"
                fill="none"
                stroke="white"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path d="M12 17h8M12 20.5h8" stroke="white" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-white/12 bg-[color-mix(in_oklab,var(--stage)_93%,white)] shadow-2xl shadow-black/40">
          <p className="flex items-center justify-between gap-3 border-b border-white/12 px-4 py-3 text-sm font-medium text-white">
            All clients
            <span className="text-xs font-normal text-muted-foreground">Synthetic data</span>
          </p>
          <ul className="divide-y divide-white/[0.08]">
            {ENTRIES.map((e, i) => (
              <li
                key={e.area}
                className="relative grid grid-cols-[auto_minmax(0,1fr)_7.25rem] items-center gap-3 px-4 [--row:0.8rem] lg:[--row:1.15rem] compact:[--row:0.6rem]"
              >
                {/* The entry lights up while it is being written. */}
                <span
                  className="absolute inset-0 bg-[linear-gradient(to_right,color-mix(in_oklab,var(--c)_26%,transparent),transparent_75%)] opacity-0 motion-safe:animate-site-post"
                  style={{
                    ["--c" as string]: CLIENTS[e.client].color,
                    animationDelay: `${i * 2}s`,
                  }}
                />
                <e.icon className="relative size-[18px] text-sidebar-foreground" />
                <div className="relative min-w-0 py-(--row)">
                  <p className="text-sm font-medium text-white">{e.area}</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ background: CLIENTS[e.client].color }}
                    />
                    {CLIENTS[e.client].name}
                  </p>
                </div>
                <div className="relative self-stretch border-l border-white/12 py-(--row) pl-3">
                  <p className="tabular text-sm font-medium text-white">{e.value}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{e.source}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <figcaption className="relative">
        <span className="sr-only">
          Illustration: three client tenants in Azure flow through CloudLedger into one list with
          infrastructure, costs, security, monitoring and changes.
        </span>
        <MotionToggle />
      </figcaption>
    </figure>
  );
}

function Lines({ paths, trunk, className }: { paths: string[]; trunk: string; className: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className={`absolute inset-0 size-full overflow-visible ${className}`}
    >
      {paths.map((d, i) => (
        <FlowLine key={d} d={d} color={CLIENTS[i]!.color} delay={-i * 1.1} />
      ))}
      <FlowLine d={trunk} color="white" delay={-0.6} />
    </svg>
  );
}
