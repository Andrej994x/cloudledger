import {
  Activity,
  AppWindow,
  History,
  Lightbulb,
  Server,
  ShieldCheck,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { Section, SectionHeading, SyntheticTag } from "./parts";

const CHALLENGES = [
  {
    title: "Many tenants, many subscriptions",
    text: "Each one has its own sign-in, its own scope and its own permissions.",
  },
  {
    title: "The same check, portal after portal",
    text: "Switching between portals costs time and breaks concentration.",
  },
  {
    title: "Information in separate services",
    text: "Infrastructure, costs, security and operations each live in a different place.",
  },
  {
    title: "No overview across clients",
    text: "Comparing clients means exporting data and joining it by hand.",
  },
  {
    title: "Changes and priorities get lost",
    text: "It is hard to see what changed, who is on it and what should come first.",
  },
];

const AREAS: { label: string; icon: LucideIcon }[] = [
  { label: "Inventory", icon: Server },
  { label: "Costs", icon: Wallet },
  { label: "Security", icon: ShieldCheck },
  { label: "Health", icon: Activity },
  { label: "Changes", icon: History },
  { label: "Advisor", icon: Lightbulb },
];
const ROWS = ["Northstar", "Meridian", "Horizon", "Internal IT"];

export function Problem() {
  return (
    <Section titleId="problem-title">
      <SectionHeading id="problem-title" title="Every new client adds more places to look">
        Cloud portals are built around one tenant at a time. If you look after several, a simple
        question has to be asked again for each of them.
      </SectionHeading>
      <div className="mt-14 grid items-start gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <PlacesToLook />
        <ul className="divide-y border-y">
          {CHALLENGES.map((c) => (
            <li key={c.title} className="py-5">
              <h3 className="font-semibold">{c.title}</h3>
              <p className="mt-1 text-[15px] leading-relaxed text-muted-foreground">{c.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}

/** Four clients times six areas: every cell is a separate portal view, one lights up at a time. */
function PlacesToLook() {
  const columns =
    "grid grid-cols-[4.75rem_repeat(6,minmax(0,1fr))] sm:grid-cols-[6.5rem_repeat(6,minmax(0,1fr))]";
  return (
    <figure data-visual className="rounded-xl border bg-surface p-4 shadow-sm sm:p-6">
      <div aria-hidden>
        <div className={`${columns} items-end pb-3 text-center text-xs text-muted-foreground`}>
          <span />
          {AREAS.map((a) => (
            <span key={a.label} className="flex flex-col items-center gap-1.5">
              <a.icon className="size-4" />
              <span className="hidden sm:block">{a.label}</span>
            </span>
          ))}
        </div>
        {ROWS.map((client, r) => (
          <div key={client} className={`${columns} items-center border-t`}>
            <span className="truncate pr-2 text-xs font-medium sm:text-sm">{client}</span>
            {AREAS.map((a, c) => (
              <span
                key={a.label}
                className="relative flex h-12 items-center justify-center text-muted-foreground/60 sm:h-14"
              >
                <AppWindow className="size-5" />
                <span
                  className="absolute inset-1 flex items-center justify-center rounded-md bg-primary text-primary-foreground opacity-0 motion-safe:animate-site-hop"
                  style={{ animationDelay: `${(r * AREAS.length + c) * 0.75}s` }}
                >
                  <AppWindow className="size-5" />
                </span>
              </span>
            ))}
          </div>
        ))}
        <div className={`${columns} mt-5 items-center rounded-lg bg-sidebar text-white`}>
          <span className="pl-3 text-xs font-medium sm:pl-4 sm:text-sm">
            <span className="sm:hidden">One view</span>
            <span className="hidden sm:inline">CloudLedger</span>
          </span>
          {AREAS.map((a) => (
            <span
              key={a.label}
              className="flex h-14 items-center justify-center text-sidebar-primary"
            >
              <a.icon className="size-5" />
            </span>
          ))}
        </div>
      </div>
      <figcaption className="mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-sm">
        <span>
          Four clients and six areas are 24 places to look.{" "}
          <span className="text-muted-foreground">In CloudLedger they are one.</span>
        </span>
        <SyntheticTag />
      </figcaption>
    </figure>
  );
}
