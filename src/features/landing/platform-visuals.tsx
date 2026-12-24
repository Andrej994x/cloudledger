import { AppWindow, Boxes, Database, Globe, KeyRound, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { FlowLine } from "./parts";

/**
 * Three small original illustrations, HTML and SVG only, one idea each. All names and numbers are
 * synthetic; the section says so once for all of them. Nothing here shows a CloudLedger score or
 * recommendation: the score carries Microsoft's name.
 */

const NODES: { icon: LucideIcon; type: string; className?: string }[] = [
  { icon: Globe, type: "Web", className: "row-span-2 self-center" },
  { icon: AppWindow, type: "App" },
  { icon: Database, type: "SQL" },
  { icon: Boxes, type: "Cluster" },
  { icon: KeyRound, type: "Vault" },
];

export function InfrastructureVisual() {
  return (
    <div className="relative isolate mx-auto grid w-full max-w-80 grid-cols-3 gap-x-8 gap-y-6 md:gap-x-4 lg:gap-x-8">
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 -z-10 size-full"
      >
        <FlowLine d="M14 50 C32 50 32 22 50 22" color="var(--primary)" />
        <FlowLine d="M14 50 C32 50 32 78 50 78" color="var(--primary)" delay={-1.2} />
        <FlowLine d="M50 22 L86 22" color="var(--chart-3)" delay={-0.5} />
        <FlowLine d="M50 78 L86 78" color="var(--chart-3)" delay={-2} />
      </svg>
      {NODES.map((n) => (
        <div
          key={n.type}
          className={cn(
            "flex min-w-0 flex-col items-center gap-1.5 rounded-xl border bg-card px-1 py-3 text-xs shadow-xs",
            n.className,
          )}
        >
          <n.icon className="size-5 text-primary" />
          {n.type}
        </div>
      ))}
    </div>
  );
}

const DAYS = [46, 52, 49, 58, 55, 41, 40, 57, 61, 59, 64, 62, 47, 45, 63, 66];

export function CostVisual() {
  return (
    <div>
      <p className="tabular text-3xl font-semibold tracking-tight">€12,480</p>
      <p className="mt-0.5 text-sm text-muted-foreground">Actual cost this month</p>
      <div className="mt-5 flex h-24 items-end gap-1 border-b">
        {DAYS.map((h, i) => (
          <span
            key={i}
            className="flex-1 rounded-t-[3px] bg-chart-1"
            style={{ height: `${h * 1.45}%` }}
          />
        ))}
      </div>
    </div>
  );
}

export function SecurityVisual() {
  const ring = { cx: 18, cy: 18, r: 15.5, fill: "none", strokeWidth: 2.6 };
  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative size-32">
        <svg viewBox="0 0 36 36" className="size-full -rotate-90">
          <circle {...ring} stroke="var(--secondary)" />
          <circle
            {...ring}
            stroke="var(--chart-3)"
            strokeLinecap="round"
            strokeDasharray={`${(38 / 58) * 97.4} 97.4`}
          />
        </svg>
        <p className="tabular absolute inset-0 flex flex-col items-center justify-center text-3xl leading-none font-semibold">
          38
          <span className="mt-1.5 text-xs font-normal text-muted-foreground">of 58</span>
        </p>
      </div>
      <p className="text-sm text-muted-foreground">Microsoft Secure Score</p>
    </div>
  );
}
