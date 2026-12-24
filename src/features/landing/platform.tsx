import { Activity, Building2, History, ListChecks, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Section, SectionHeading } from "./parts";
import { CostVisual, InfrastructureVisual, SecurityVisual } from "./platform-visuals";

/** Every item names something the V1 application does (docs/PRODUCT_CONTRACT.md §4 and §5). */
const MAIN: { title: string; text: string; visual: ReactNode }[] = [
  {
    title: "Infrastructure",
    text: "The resources of all your clients, and how they connect.",
    visual: <InfrastructureVisual />,
  },
  {
    title: "Costs",
    text: "What each client spends, as Microsoft reports it, with budgets and alerts.",
    visual: <CostVisual />,
  },
  {
    title: "Security",
    text: "Microsoft's findings and Secure Score, next to your own governance rules.",
    visual: <SecurityVisual />,
  },
];

const MORE: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Building2,
    title: "Clients",
    text: "Kept apart, with access only for the people you choose.",
  },
  { icon: Activity, title: "Monitoring", text: "Health, alerts and backups in one list." },
  { icon: History, title: "Changes", text: "What changed, when, and the values before and after." },
  {
    icon: ListChecks,
    title: "Actions",
    text: "Every recommendation can have an owner and a due date.",
  },
];

export function Platform() {
  return (
    <Section id="platform" titleId="platform-title" tone="raised">
      <SectionHeading id="platform-title" title="One place for the whole estate" centered>
        Microsoft provides the data and the findings. CloudLedger brings them together for all your
        clients.
      </SectionHeading>
      <div className="mt-14 grid gap-x-8 gap-y-12 md:grid-cols-3 lg:mt-16 lg:gap-x-10">
        {MAIN.map((a) => (
          <article key={a.title} className="min-w-0">
            <div
              aria-hidden
              data-visual
              className="flex h-56 flex-col justify-center rounded-2xl border bg-background p-6 md:h-60 md:p-4 lg:p-7"
            >
              {a.visual}
            </div>
            <h3 className="mt-6 text-xl font-semibold tracking-tight">{a.title}</h3>
            <p className="mt-2 leading-relaxed text-pretty text-muted-foreground">{a.text}</p>
          </article>
        ))}
      </div>
      <ul className="mt-14 grid gap-x-8 gap-y-8 border-t pt-10 sm:grid-cols-2 lg:mt-16 lg:grid-cols-4 lg:gap-x-10">
        {MORE.map((m) => (
          <li key={m.title} className="flex gap-4">
            <m.icon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
            <div>
              <h3 className="font-semibold">{m.title}</h3>
              <p className="mt-1 text-[15px] leading-relaxed text-pretty text-muted-foreground">
                {m.text}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-10 text-sm text-muted-foreground lg:text-center">
        The illustrations use synthetic data.
      </p>
    </Section>
  );
}
