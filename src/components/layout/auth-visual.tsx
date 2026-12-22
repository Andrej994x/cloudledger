import { KeyRound, Layers, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Brand panel of the authentication pages: the tagline, an illustrative "cloud estate" (cards
 * floating around a network with one hub, pure CSS/SVG, no images) and three product facts.
 *
 * - Dark in both themes (sidebar surface), so it reads as a brand area next to the form.
 * - The cards are cells of a grid and float inside the gap between them, so they never cover
 *   each other. Their size, the gaps and the floating distance follow the width and height the
 *   scene gets; a low window shows one row of cards, a very low one none.
 * - The illustration is decorative (`aria-hidden`) and labelled on screen as synthetic.
 * - Every animation uses `motion-safe:`; with reduced motion the scene is static.
 */

/** Links from the hub (the middle) towards the centre of each card, in percent of the scene. */
const LINKS = ["M50 50 L25 25", "M50 50 L75 25", "M50 50 L25 75", "M50 50 L75 75"] as const;
/** Resource nodes in the gaps between the cards, in percent of the scene. */
const NODES = [
  { x: 50, y: 4 },
  { x: 74, y: 50 },
  { x: 98, y: 50 },
  { x: 50, y: 96 },
  { x: 26, y: 50 },
  { x: 2, y: 50 },
] as const;
/** The spokes of the outer nodes; the inner ones lie on them. */
const SPOKES = ["M50 50 L50 4", "M50 50 L98 50", "M50 50 L50 96", "M50 50 L2 50"] as const;

/** The network and its hub need the gap between two rows of cards. */
const TWO_ROWS_ONLY = "[@container(height<13rem)]:hidden";

function Network() {
  return (
    <div className={cn("absolute inset-0 -z-10", TWO_ROWS_ONLY)}>
      {/* Faint orbits behind the cards. */}
      {[42, 72, 104].map((size) => (
        <span
          key={size}
          className="absolute top-1/2 left-1/2 aspect-square -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/[0.06]"
          style={{ width: `calc(var(--u) * ${size})` }}
        />
      ))}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
        {[...LINKS, ...SPOKES].map((d, i) => (
          <g key={d} fill="none" strokeLinecap="round">
            <path
              d={d}
              stroke="white"
              strokeOpacity={i < LINKS.length ? 0.22 : 0.1}
              strokeWidth="1.25"
              vectorEffect="non-scaling-stroke"
            />
            {/* Data flowing towards the hub. */}
            <path
              d={d}
              stroke={i % 2 ? "var(--chart-3)" : "var(--sidebar-primary)"}
              strokeOpacity="0.9"
              strokeWidth="1.75"
              strokeDasharray="3 17"
              vectorEffect="non-scaling-stroke"
              className="motion-safe:animate-auth-flow"
              style={{ animationDelay: `${-i * 0.45}s`, animationDirection: "reverse" }}
            />
          </g>
        ))}
      </svg>
      {NODES.map((n, i) => (
        <span
          key={i}
          className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sidebar-primary bg-sidebar"
          style={{ left: `${n.x}%`, top: `${n.y}%` }}
        >
          <span
            className="absolute -inset-4 rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--sidebar-primary)_60%,transparent),transparent)] motion-safe:animate-auth-glow"
            style={{ animationDelay: `${-i * 0.7}s` }}
          />
        </span>
      ))}
    </div>
  );
}

function Hub() {
  return (
    <div className="absolute top-1/2 left-1/2 -z-10 -translate-x-1/2 -translate-y-1/2">
      <span className="absolute -inset-[60%] rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--primary)_80%,transparent),transparent)] motion-safe:animate-auth-glow" />
      <span className="absolute inset-0 rounded-full border border-sidebar-primary/60 motion-safe:animate-auth-pulse" />
      <span className="relative flex size-[clamp(2.5rem,calc(var(--u)*10),4.5rem)] items-center justify-center rounded-full bg-primary shadow-lg ring-1 shadow-black/40 ring-white/35">
        <svg viewBox="7 9 18 14" className="w-1/2" fill="none" stroke="white" strokeWidth="1.8">
          <path
            d="M9.5 20.5a4.5 4.5 0 0 1 .9-8.9 6 6 0 0 1 11.4 1.3 3.8 3.8 0 0 1-.3 7.6Z"
            strokeLinejoin="round"
          />
          <path d="M12 17h8" strokeLinecap="round" />
        </svg>
      </span>
    </div>
  );
}

/** Floats at its own phase. Opaque, so the links end at its edge, not behind its text. */
function FloatingCard({
  className,
  delay,
  children,
}: {
  className?: string;
  delay: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("min-w-0 motion-safe:animate-auth-float", className)}
      style={{ animationDelay: delay }}
    >
      <div className="flex h-full min-h-[min(calc(var(--u)*24),11rem)] flex-col justify-center rounded-xl border border-white/10 bg-[color-mix(in_oklab,var(--sidebar)_91%,white)] p-[clamp(0.75rem,calc(var(--u)*4),1.5rem)] text-white shadow-xl shadow-black/30 transition duration-300 hover:-translate-y-0.5 hover:border-white/20 hover:bg-[color-mix(in_oklab,var(--sidebar)_87%,white)]">
        {children}
      </div>
    </div>
  );
}

const BARS = [38, 52, 44, 61, 57, 72, 66];
const LABEL = "text-[clamp(0.75rem,calc(var(--u)*2.4),0.9375rem)] leading-snug text-sidebar-muted";
const VALUE = "tabular text-[clamp(1.25rem,calc(var(--u)*4.4),2rem)] leading-tight font-semibold";

/**
 * `--u` is one percent of the smaller side of the scene (the width counts a little less, so
 * the text of two cards fits beside each other). Everything that scales is a multiple of it.
 */
function Scene() {
  return (
    <div
      aria-hidden
      className="relative isolate grid w-full auto-rows-fr grid-cols-2 gap-x-[clamp(3.5rem,11cqw,7rem)] gap-y-[clamp(3rem,21cqh,10rem)] [--auth-float:clamp(4px,2.2cqh,14px)] [--u:min(1cqh,0.9cqw)] [@container(height<6rem)]:hidden"
    >
      <Network />
      <Hub />

      <FloatingCard delay="0s">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className={LABEL}>Spend this month</p>
            <p className={cn("mt-0.5", VALUE)}>€48,210</p>
          </div>
          <div className="flex h-[clamp(2.25rem,calc(var(--u)*9),4.5rem)] w-[clamp(3.5rem,calc(var(--u)*13),7rem)] shrink-0 items-end gap-1">
            {BARS.map((h, i) => (
              <span
                key={i}
                className={cn(
                  "flex-1 rounded-t-[2px]",
                  i === BARS.length - 1 ? "bg-sidebar-primary" : "bg-white/20",
                )}
                style={{ height: `${h}%` }}
              />
            ))}
          </div>
        </div>
      </FloatingCard>

      <FloatingCard delay="-2.4s">
        <div className="flex items-center gap-3">
          <svg
            viewBox="0 0 36 36"
            className="size-[clamp(2.5rem,calc(var(--u)*9),4.5rem)] shrink-0 -rotate-90"
          >
            <circle
              cx="18"
              cy="18"
              r="15"
              fill="none"
              stroke="white"
              strokeOpacity="0.12"
              strokeWidth="4"
            />
            <circle
              cx="18"
              cy="18"
              r="15"
              fill="none"
              stroke="var(--chart-3)"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray={`${0.81 * 94.25} 94.25`}
            />
          </svg>
          <div className="min-w-0">
            <p className={LABEL}>Microsoft Secure Score</p>
            <p className={cn("mt-0.5", VALUE)}>
              81<span className="text-[0.7em] font-normal text-sidebar-muted"> / 100</span>
            </p>
          </div>
        </div>
      </FloatingCard>

      <FloatingCard delay="-1.2s" className={TWO_ROWS_ONLY}>
        <p className={LABEL}>Recommendations</p>
        <p className="mt-0.5 text-[clamp(1rem,calc(var(--u)*3.4),1.5rem)] leading-tight font-semibold">
          7 to review
        </p>
        <p className={cn("mt-0.5", LABEL)}>Microsoft-sourced</p>
      </FloatingCard>

      <FloatingCard delay="-4.8s" className={TWO_ROWS_ONLY}>
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="text-[clamp(0.875rem,calc(var(--u)*2.9),1.25rem)] leading-tight font-medium">
            Contoso · Azure
          </p>
          <span className="inline-flex items-center gap-1.5 text-xs text-sidebar-foreground">
            <span className="size-1.5 rounded-full bg-chart-3" />
            Synced
          </span>
        </div>
        <p className={cn("mt-0.5", LABEL)}>214 resources</p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full w-[86%] rounded-full bg-gradient-to-r from-sidebar-primary to-chart-3" />
        </div>
      </FloatingCard>
    </div>
  );
}

const FACTS = [
  { icon: ShieldCheck, text: "Read-only access to every cloud account" },
  { icon: KeyRound, text: "Credentials encrypted with AES-256-GCM" },
  { icon: Layers, text: "Tenant isolation enforced in the database" },
] as const;

export function AuthVisual() {
  return (
    <aside
      aria-label="About CloudLedger"
      className="relative isolate hidden overflow-hidden border-sidebar-border bg-sidebar text-sidebar-foreground lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-l"
    >
      {/* Ambient light and a faint grid, fading towards the edges. */}
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-[radial-gradient(55%_45%_at_70%_30%,color-mix(in_oklab,var(--primary)_45%,transparent),transparent_70%),radial-gradient(45%_40%_at_15%_85%,color-mix(in_oklab,var(--chart-3)_22%,transparent),transparent_70%)]"
      />
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,rgb(255_255_255/0.05)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.05)_1px,transparent_1px)] [mask-image:radial-gradient(75%_65%_at_50%_45%,black,transparent)] bg-[size:44px_44px]"
      />

      {/* One column with shared edges; very wide screens keep it in the middle. */}
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-8 pt-14 pb-8 xl:px-14 min-[125rem]:max-w-5xl compact:pt-8 compact:pb-6">
        <p className="text-3xl leading-tight font-semibold tracking-tight text-balance text-white xl:text-4xl compact:text-3xl">
          Your entire cloud estate.{" "}
          <span className="block bg-gradient-to-r from-sidebar-primary to-chart-3 bg-clip-text text-transparent">
            One clear view.
          </span>
        </p>
        <p className="mt-3 text-sm leading-relaxed text-pretty text-sidebar-foreground compact:mt-2">
          Inventory, costs, security and recommendations for every client, in one place.
        </p>

        <div className="[container-type:size] my-6 flex min-h-0 flex-1 items-center compact:my-4">
          <Scene />
        </div>

        <ul className="grid gap-2.5 text-sm compact:gap-1.5">
          {FACTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5">
                <Icon aria-hidden className="size-3.5 text-sidebar-primary" />
              </span>
              {text}
            </li>
          ))}
        </ul>
        <p className="mt-5 text-xs text-sidebar-muted compact:mt-3">
          Illustration with synthetic data.
        </p>
      </div>
    </aside>
  );
}
