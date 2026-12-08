import { KeyRound, Layers, ShieldCheck } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { LogoMark } from "@/components/shared/logo";
import { cn } from "@/lib/utils";

/**
 * Brand panel of the authentication pages: the tagline, an illustrative "cloud estate"
 * (an SVG network with floating cards, pure CSS/SVG, no images) and three product facts.
 *
 * - Dark in both themes (sidebar surface), so it reads as a brand area next to the form.
 * - The illustration is decorative (`aria-hidden`) and labelled on screen as synthetic.
 * - Every animation uses `motion-safe:`; with reduced motion the scene is static.
 */

const HUB = { x: 320, y: 250 };
const NODES = [
  { x: 96, y: 116 },
  { x: 300, y: 64 },
  { x: 532, y: 104 },
  { x: 594, y: 268 },
  { x: 520, y: 428 },
  { x: 318, y: 464 },
  { x: 124, y: 404 },
  { x: 56, y: 262 },
] as const;
/** Links between neighbouring nodes (indexes into NODES), in addition to the hub spokes. */
const RING: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
  [7, 0],
];

function curve(a: { x: number; y: number }, b: { x: number; y: number }) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  // Bend each link slightly away from the hub so the network feels organic.
  const dx = mx - HUB.x;
  const dy = my - HUB.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx + (dx / len) * 18;
  const cy = my + (dy / len) * 18;
  return `M${a.x} ${a.y} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x} ${b.y}`;
}

function NetworkScene() {
  const spokes = NODES.map((n) => curve(HUB, n));
  const ring = RING.map(([a, b]) => curve(NODES[a]!, NODES[b]!));
  return (
    <svg
      viewBox="0 0 640 520"
      className="absolute inset-0 size-full"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden
    >
      <defs>
        <linearGradient id="auth-flow-stroke" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--sidebar-primary)" />
          <stop offset="100%" stopColor="var(--chart-3)" />
        </linearGradient>
        <radialGradient id="auth-node-glow">
          <stop offset="0%" stopColor="var(--sidebar-primary)" stopOpacity="0.75" />
          <stop offset="100%" stopColor="var(--sidebar-primary)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="auth-hub-glow">
          <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.9" />
          <stop offset="60%" stopColor="var(--primary)" stopOpacity="0.25" />
          <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Static links. */}
      <g fill="none" stroke="white" strokeOpacity="0.1" strokeWidth="1.25">
        {[...spokes, ...ring].map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>

      {/* Data flowing towards the hub along each spoke. */}
      <g fill="none" stroke="url(#auth-flow-stroke)" strokeWidth="1.75" strokeLinecap="round">
        {spokes.map((d, i) => (
          <path
            key={i}
            d={d}
            strokeDasharray="3 37"
            strokeOpacity="0.9"
            className="motion-safe:animate-auth-flow"
            style={{ animationDelay: `${-i * 0.45}s`, animationDirection: "reverse" }}
          />
        ))}
      </g>

      {/* Hub. */}
      <circle
        cx={HUB.x}
        cy={HUB.y}
        r="88"
        fill="url(#auth-hub-glow)"
        className="motion-safe:animate-auth-glow"
      />
      <circle
        cx={HUB.x}
        cy={HUB.y}
        r="34"
        fill="none"
        stroke="var(--sidebar-primary)"
        strokeOpacity="0.6"
        className="origin-center [transform-box:fill-box] motion-safe:animate-auth-pulse"
      />
      <circle cx={HUB.x} cy={HUB.y} r="26" fill="var(--primary)" />
      <circle
        cx={HUB.x}
        cy={HUB.y}
        r="26"
        fill="none"
        stroke="white"
        strokeOpacity="0.35"
        strokeWidth="1.5"
      />
      <g transform={`translate(${HUB.x - 13} ${HUB.y - 13}) scale(0.8125)`}>
        <path
          d="M9.5 20.5a4.5 4.5 0 0 1 .9-8.9 6 6 0 0 1 11.4 1.3 3.8 3.8 0 0 1-.3 7.6Z"
          fill="none"
          stroke="white"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path d="M12 17h8M12 20.5h8" stroke="white" strokeWidth="2" strokeLinecap="round" />
      </g>

      {/* Resource nodes. */}
      {NODES.map((n, i) => (
        <g key={i}>
          <circle
            cx={n.x}
            cy={n.y}
            r="22"
            fill="url(#auth-node-glow)"
            className="motion-safe:animate-auth-glow"
            style={{ animationDelay: `${-i * 0.7}s` }}
          />
          <circle
            cx={n.x}
            cy={n.y}
            r="5.5"
            fill="var(--sidebar)"
            stroke="var(--sidebar-primary)"
            strokeWidth="2"
          />
        </g>
      ))}
    </svg>
  );
}

function FloatingCard({
  className,
  delay,
  children,
}: {
  className: string;
  delay: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("absolute motion-safe:animate-auth-float", className)}
      style={{ animationDelay: delay } as CSSProperties}
    >
      <div className="rounded-xl border border-white/10 bg-white/[0.07] p-3.5 text-white shadow-2xl ring-1 shadow-black/40 ring-white/5 backdrop-blur-md transition duration-300 hover:-translate-y-0.5 hover:border-white/20 hover:bg-white/[0.1]">
        {children}
      </div>
    </div>
  );
}

const BARS = [38, 52, 44, 61, 57, 72, 66];

function Scene() {
  return (
    <div
      aria-hidden
      className="relative mx-auto aspect-[640/520] w-[min(100cqw,calc(100cqh*640/520),560px)]"
    >
      <NetworkScene />

      <FloatingCard className="top-[4%] left-[-2%] w-44" delay="0s">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">
          Spend this month
        </p>
        <p className="tabular mt-1 text-xl font-semibold">€48,210</p>
        <div className="mt-2 flex h-8 items-end gap-1">
          {BARS.map((h, i) => (
            <span
              key={i}
              className={cn(
                "flex-1 rounded-t-[3px]",
                i === BARS.length - 1 ? "bg-sidebar-primary" : "bg-white/20",
              )}
              style={{ height: `${h}%` }}
            />
          ))}
        </div>
      </FloatingCard>

      <FloatingCard className="top-[10%] right-[-3%] w-48" delay="-2.4s">
        <div className="flex items-center gap-3">
          <svg viewBox="0 0 36 36" className="size-11 shrink-0 -rotate-90">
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
          <div>
            <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">
              Security posture
            </p>
            <p className="tabular text-lg font-semibold">
              81<span className="text-sm font-normal text-sidebar-muted"> / 100</span>
            </p>
          </div>
        </div>
      </FloatingCard>

      <FloatingCard className="right-[2%] bottom-[2%] w-52" delay="-4.8s">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">Contoso · Azure</p>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-sidebar-foreground">
            <span className="size-1.5 rounded-full bg-chart-3" />
            Synced
          </span>
        </div>
        <p className="mt-1 text-xs text-sidebar-muted">2 subscriptions · 214 resources</p>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full w-[86%] rounded-full bg-gradient-to-r from-sidebar-primary to-chart-3" />
        </div>
      </FloatingCard>

      <FloatingCard className="bottom-[10%] left-[0%] w-40" delay="-1.2s">
        <p className="text-[11px] font-medium tracking-wide text-sidebar-muted uppercase">
          Recommendations
        </p>
        <p className="mt-1 text-sm font-medium">7 to review</p>
        <p className="text-xs text-sidebar-muted">Microsoft-sourced</p>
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

      <div className="flex flex-1 flex-col px-10 pt-10 pb-8 xl:px-14">
        <div className="flex items-center gap-2.5 text-white">
          <LogoMark className="size-8" />
          <span className="text-base font-semibold tracking-tight">CloudLedger</span>
        </div>

        <p className="mt-8 max-w-lg text-3xl leading-tight font-semibold tracking-tight text-balance text-white xl:text-4xl">
          Your entire cloud estate.{" "}
          <span className="block bg-gradient-to-r from-sidebar-primary to-chart-3 bg-clip-text text-transparent">
            One clear view.
          </span>
        </p>
        <p className="mt-3 max-w-md text-sm leading-relaxed text-pretty text-sidebar-foreground">
          Inventory, costs, security and recommendations for every client, in one place.
        </p>

        <div className="[container-type:size] flex min-h-0 flex-1 items-center py-6">
          <Scene />
        </div>

        <ul className="grid gap-2.5 text-sm">
          {FACTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5">
                <Icon aria-hidden className="size-3.5 text-sidebar-primary" />
              </span>
              {text}
            </li>
          ))}
        </ul>
        <p className="mt-5 text-xs text-sidebar-muted">Illustration with synthetic data.</p>
      </div>
    </aside>
  );
}
