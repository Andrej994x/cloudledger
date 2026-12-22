import {
  AppWindow,
  ArrowRight,
  Boxes,
  Building2,
  Database,
  Globe,
  KeyRound,
  Lock,
  ScrollText,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { FlowLine } from "./parts";

/**
 * Small original illustrations of the product areas, HTML and SVG only. All names and numbers
 * are synthetic; the grid says so once for all of them. Nothing here shows a CloudLedger score,
 * forecast or recommendation: scores, forecasts and advice carry Microsoft's name.
 */

const NODES: { icon: LucideIcon; name: string; type: string; className: string }[] = [
  { icon: Globe, name: "agw-prod", type: "Gateway", className: "row-span-2 self-center" },
  { icon: AppWindow, name: "app-portal", type: "App Service", className: "" },
  { icon: Database, name: "sql-orders", type: "SQL", className: "" },
  { icon: Boxes, name: "aks-orders", type: "Kubernetes", className: "" },
  { icon: KeyRound, name: "kv-shared", type: "Key Vault", className: "" },
];

export function InfrastructureVisual() {
  return (
    <div className="flex flex-1 flex-col justify-between gap-5">
      <div className="relative isolate my-auto grid grid-cols-3 gap-x-3 gap-y-8 min-[22.5rem]:gap-x-5 sm:gap-x-14 sm:gap-y-10">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 -z-10 size-full"
        >
          <FlowLine d="M16.7 50 C32 50 34 24 50 24" color="var(--sidebar-primary)" />
          <FlowLine d="M16.7 50 C32 50 34 76 50 76" color="var(--sidebar-primary)" delay={-1.2} />
          <FlowLine d="M50 24 L83.3 24" color="var(--chart-3)" delay={-0.5} />
          <FlowLine d="M50 76 C64 76 68 24 83.3 24" color="var(--chart-3)" delay={-2} />
          <path
            d="M50 76 L83.3 76"
            stroke="white"
            strokeOpacity="0.5"
            strokeWidth="1.5"
            strokeDasharray="5 5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {NODES.map((n) => (
          <div
            key={n.name}
            className={cn(
              "flex min-w-0 flex-col items-center gap-1.5 rounded-lg border border-white/12 bg-[color-mix(in_oklab,var(--stage)_90%,white)] px-1 py-2.5 text-center sm:flex-row sm:gap-3 sm:px-3 sm:text-left",
              n.className,
            )}
          >
            <n.icon className="size-4 shrink-0 text-sidebar-primary sm:size-5" />
            <div className="max-w-full min-w-0">
              <p className="truncate font-mono text-xs text-white max-sm:hidden">{n.name}</p>
              <p className="truncate text-[11px] text-white min-[22.5rem]:text-xs sm:text-muted-foreground">
                {n.type}
              </p>
            </div>
          </div>
        ))}
      </div>
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="w-5 border-t-2 border-sidebar-primary" /> Verified in Azure
        </span>
        <span className="flex items-center gap-2">
          <span className="w-5 border-t-2 border-dashed border-white/50" /> Inferred
        </span>
      </p>
    </div>
  );
}

export function ClientsVisual() {
  const clients = [
    { name: "Northstar", access: ["AK", "BM"], color: "bg-primary" },
    { name: "Meridian", access: ["AK"], color: "bg-chart-3" },
    { name: "Horizon", access: ["AK", "CR"], color: "bg-chart-4" },
  ];
  return (
    <div className="my-auto">
      <p className="flex items-center gap-2.5 text-sm font-medium">
        <span className="flex size-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <Building2 className="size-4" />
        </span>
        Your organization
      </p>
      <ul className="ml-4 border-l pt-3">
        {clients.map((c) => (
          <li key={c.name} className="flex items-center gap-2 py-1.5">
            <span className="w-4 border-t" />
            <span className="flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm">
              <span className={cn("size-2 shrink-0 rounded-full", c.color)} />
              <span className="truncate">{c.name}</span>
              <span className="ml-auto flex -space-x-1">
                {c.access.map((a) => (
                  <span
                    key={a}
                    className="flex size-6 items-center justify-center rounded-full border-2 border-card bg-secondary text-[10px] font-medium text-secondary-foreground"
                  >
                    {a}
                  </span>
                ))}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const DAYS = [
  46, 52, 49, 58, 55, 41, 40, 57, 61, 59, 64, 62, 47, 45, 63, 66, 65, 69, 68, 51, 50, 70, 71, 69,
];
const ACTUAL_DAYS = 16;

export function CostVisual() {
  return (
    <div className="my-auto">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="tabular text-2xl font-semibold tracking-tight">
          €12,480
          <span className="ml-2 text-sm font-normal tracking-normal text-muted-foreground">
            this month
          </span>
        </p>
        <p className="text-sm text-muted-foreground">Budget €18,000</p>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className="h-full w-[69%] rounded-full bg-primary" />
      </div>
      <div className="mt-6 flex h-36 items-end gap-[3px] border-b">
        {DAYS.map((h, i) => (
          <span
            key={i}
            className={cn(
              "flex-1 rounded-t-[3px]",
              i < ACTUAL_DAYS
                ? "bg-chart-1"
                : "border border-b-0 border-dashed border-muted-foreground/70",
            )}
            style={{ height: `${h * 1.3}%` }}
          />
        ))}
      </div>
      <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[2px] bg-chart-1" /> Actual cost
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[2px] border border-dashed border-muted-foreground" />
          Forecast by Microsoft
        </span>
      </p>
    </div>
  );
}

export function SecurityVisual() {
  const rows: { icon: LucideIcon; label: string; source: string; value: string }[] = [
    { icon: ShieldAlert, label: "Unhealthy findings", source: "Defender for Cloud", value: "7" },
    { icon: ScrollText, label: "Non-compliant states", source: "Azure Policy", value: "12" },
    { icon: KeyRound, label: "Role assignments", source: "Azure RBAC", value: "48" },
    { icon: Lock, label: "Resource locks", source: "Resource Manager", value: "5" },
  ];
  return (
    <div className="my-auto grid items-center gap-6 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-8">
      <div className="flex items-center gap-4 sm:flex-col sm:gap-3 sm:text-center">
        <div className="relative size-24 sm:size-28">
          <svg viewBox="0 0 36 36" className="size-full -rotate-90">
            <circle
              cx="18"
              cy="18"
              r="15.5"
              fill="none"
              stroke="var(--secondary)"
              strokeWidth="3"
            />
            <circle
              cx="18"
              cy="18"
              r="15.5"
              fill="none"
              stroke="var(--chart-3)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={`${(38 / 58) * 97.4} 97.4`}
            />
          </svg>
          <p className="tabular absolute inset-0 flex flex-col items-center justify-center text-2xl font-semibold">
            38
            <span className="text-xs font-normal text-muted-foreground">of 58</span>
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          Microsoft
          <br />
          Secure Score
        </p>
      </div>
      <ul className="divide-y">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-3 py-2.5 text-sm">
            <r.icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              {r.label}
              <span className="block text-xs text-muted-foreground">{r.source}</span>
            </span>
            <span className="tabular font-medium">{r.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MonitoringVisual() {
  const rows = [
    { dot: "bg-warning", label: "Service issue", detail: "Service Health", value: "Active" },
    { dot: "bg-danger", label: "CPU above limit", detail: "Azure Monitor", value: "Fired" },
    { dot: "bg-danger", label: "vm-files backup", detail: "Azure Backup", value: "Failed" },
    { dot: "bg-info", label: "4 updates found", detail: "Update Manager", value: "Assessed" },
  ];
  return (
    <ul className="my-auto divide-y rounded-lg border bg-card">
      {rows.map((r) => (
        <li key={r.label} className="flex items-center gap-3 px-3.5 py-2 text-sm">
          <span className={cn("size-2 shrink-0 rounded-full", r.dot)} />
          <span className="min-w-0 flex-1">
            {r.label}
            <span className="block text-xs text-muted-foreground">{r.detail}</span>
          </span>
          <span className="text-xs text-muted-foreground">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

export function ChangesVisual() {
  return (
    <ol className="my-auto border-l pl-5 text-sm">
      <li className="relative pb-5">
        <Dot className="bg-primary" />
        <p className="font-medium">Plan of app-portal changed</p>
        <p className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 font-mono text-xs">
          <span className="truncate rounded bg-danger-soft px-2 py-1.5 text-danger">P1v3</span>
          <ArrowRight className="size-3.5 text-muted-foreground" />
          <span className="truncate rounded bg-success-soft px-2 py-1.5 text-success">P2v3</span>
        </p>
        <p className="mt-2 text-xs text-muted-foreground">09:42 · Activity Log · sku.name</p>
      </li>
      <li className="relative">
        <Dot className="bg-chart-3" />
        <p className="font-medium">Storage account created</p>
        <p className="mt-0.5 text-xs text-muted-foreground">08:15 · Resource change history</p>
      </li>
    </ol>
  );
}

function Dot({ className }: { className: string }) {
  return (
    <span
      className={cn(
        "absolute top-1.5 -left-[25.5px] size-2.5 rounded-full ring-4 ring-surface-muted",
        className,
      )}
    />
  );
}

/** Microsoft's state and the team's status side by side: they never overwrite each other. */
export function ActionsVisual() {
  return (
    <div className="my-auto rounded-lg border bg-card text-sm">
      <div className="border-b px-3.5 py-3">
        <p className="text-xs text-muted-foreground">Azure Advisor · Cost</p>
        <p className="mt-0.5 font-medium">Review an underused virtual machine</p>
      </div>
      <dl className="grid grid-cols-2 divide-x">
        <div className="px-3.5 py-3">
          <dt className="text-xs text-muted-foreground">In Microsoft</dt>
          <dd className="mt-0.5 font-medium">Active</dd>
        </div>
        <div className="px-3.5 py-3">
          <dt className="text-xs text-muted-foreground">Your team</dt>
          <dd className="mt-0.5 font-medium text-primary">In progress</dd>
        </div>
      </dl>
      <p className="flex items-center gap-2 border-t px-3.5 py-2.5 text-xs text-muted-foreground">
        <span className="flex size-6 items-center justify-center rounded-full bg-secondary text-[10px] font-medium text-secondary-foreground">
          AK
        </span>
        Assigned · due Friday
      </p>
    </div>
  );
}
