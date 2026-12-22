import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Section, SectionHeading } from "./parts";
import {
  ActionsVisual,
  ChangesVisual,
  ClientsVisual,
  CostVisual,
  InfrastructureVisual,
  MonitoringVisual,
  SecurityVisual,
} from "./platform-visuals";

/** Every item names something the V1 application does (docs/PRODUCT_CONTRACT.md §4 and §5). */
const AREAS: {
  title: string;
  text: string;
  items: string[];
  visual: ReactNode;
  className: string;
  dark?: boolean;
}[] = [
  {
    title: "Infrastructure and asset discovery",
    text: "Know what exists, where it runs and what it depends on.",
    items: [
      "Resource inventory across tenants",
      "Subscriptions and resource groups",
      "Infrastructure maps and relationships",
      "Projects and environments",
      "Resource properties and classification",
    ],
    visual: <InfrastructureVisual />,
    className: "md:col-span-2 lg:col-span-4",
    dark: true,
  },
  {
    title: "Multi-client management",
    text: "One workspace, with every client kept apart.",
    items: [
      "Clients and cloud connections",
      "Access limited to chosen clients",
      "Reports and notifications",
      "Audit history",
    ],
    visual: <ClientsVisual />,
    className: "lg:col-span-2",
  },
  {
    title: "FinOps and cost visibility",
    text: "Costs as Microsoft reports them, never estimated by CloudLedger.",
    items: [
      "Actual cost by client, project and service",
      "Microsoft's forecast, when available",
      "Budgets with alerts at your thresholds",
      "Currencies kept separate",
    ],
    visual: <CostVisual />,
    className: "lg:col-span-3",
  },
  {
    title: "Security and governance",
    text: "Microsoft's findings and your own rules, clearly told apart.",
    items: [
      "Microsoft Defender for Cloud",
      "Secure Score, when available",
      "Azure Policy states",
      "Role assignments and resource locks",
      "Your own governance rules",
    ],
    visual: <SecurityVisual />,
    className: "lg:col-span-3",
  },
  {
    title: "Operational monitoring",
    text: "Health and alerts for all clients in one list.",
    items: [
      "Resource Health and Service Health",
      "Azure Monitor metrics and alerts",
      "Backup and patch assessment",
      "Planned maintenance, where available",
    ],
    visual: <MonitoringVisual />,
    className: "lg:col-span-2",
  },
  {
    title: "Change intelligence",
    text: "See what changed before you start searching.",
    items: ["Resource changes, value by value", "Azure Activity Log", "Microsoft's change history"],
    visual: <ChangesVisual />,
    className: "lg:col-span-2",
  },
  {
    title: "Recommendations and actions",
    text: "Turn Microsoft's advice into work someone owns.",
    items: [
      "Azure Advisor recommendations",
      "Microsoft's savings estimates, one by one",
      "Action Center with owners and due dates",
      "Status history for every item",
    ],
    visual: <ActionsVisual />,
    className: "lg:col-span-2",
  },
];

export function Platform() {
  return (
    <Section id="platform" titleId="platform-title" tone="raised">
      <SectionHeading id="platform-title" title="One place for the whole estate">
        Microsoft provides the data and the technical findings. CloudLedger organizes them by
        client, project and owner, so your team can decide what to do.
      </SectionHeading>
      <div className="mt-14 grid gap-4 md:grid-cols-2 lg:grid-cols-6 lg:gap-5">
        {AREAS.map((a) => (
          <article
            key={a.title}
            className={cn(
              "flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card",
              a.className,
            )}
          >
            <div
              className={cn(
                "border-b",
                a.dark ? "bg-sidebar [--stage:var(--sidebar)]" : "bg-surface-muted",
              )}
            >
              <div
                aria-hidden
                data-visual
                className={cn(
                  "flex min-h-56 flex-col p-5 sm:min-h-72 sm:p-6",
                  a.dark && "dark text-foreground",
                )}
              >
                {a.visual}
              </div>
            </div>
            <div
              className={cn(
                "flex-1 p-5 sm:p-6",
                a.dark && "gap-x-10 lg:grid lg:grid-cols-2 lg:items-start",
              )}
            >
              <div>
                <h3 className="text-lg font-semibold tracking-tight">{a.title}</h3>
                <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{a.text}</p>
              </div>
              <ul className={cn("mt-4 grid gap-1.5 text-sm", a.dark && "lg:mt-0")}>
                {a.items.map((i) => (
                  <li key={i} className="flex gap-2.5">
                    <span aria-hidden className="mt-[9px] h-px w-3 shrink-0 bg-primary" />
                    {i}
                  </li>
                ))}
              </ul>
            </div>
          </article>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted-foreground">
        All names and numbers in these illustrations are synthetic. What appears for a real client
        depends on what Microsoft returns for its subscriptions.
      </p>
    </Section>
  );
}
