import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { Section, SiteLink } from "./parts";
import { CONTACT_PATH, TRUST_PATH } from "./site-links";

const link = "font-medium text-primary underline underline-offset-4";

const QUESTIONS: { q: string; a: ReactNode; id?: string }[] = [
  {
    q: "Can CloudLedger modify my cloud resources?",
    a: "No. It asks for the Reader role only, and it refuses any request to Azure that is not a read before the request is sent. The statuses, owners, notes and budgets you set are kept in CloudLedger.",
  },
  {
    q: "Which cloud providers are supported?",
    a: "Microsoft Azure. Amazon Web Services and Google Cloud are planned, but they cannot be connected yet and we do not have a date for them.",
  },
  {
    q: "Do I need an account to explore the demo?",
    a: "No. The demo opens in your browser without registration or cloud credentials. All data in it is synthetic. Changes you make stay in your browser, and you can reset them at any time.",
  },
  {
    q: "How are my cloud credentials protected?",
    a: "The secret is encrypted with AES-256-GCM before it is stored, in a part of the database that the application's data API cannot read. It is used only on the server, to check a connection or to synchronize it, and it is never shown again. You can replace or revoke it whenever you want.",
  },
  {
    q: "Can I manage multiple clients?",
    a: "Yes, that is what CloudLedger is for. Each client has its own cloud connections, projects and environments. You decide whether a team member sees all clients or only some.",
  },
  {
    q: "Does CloudLedger replace the Azure Portal?",
    a: "No. You still make changes in the Azure Portal or with your own tools. CloudLedger gives you the overview across tenants, and keeps track of who works on what.",
  },
  {
    q: "Where does CloudLedger get its data?",
    a: "From Microsoft's own services, for example Resource Graph, Cost Management, Defender for Cloud, Azure Advisor, Azure Policy and Azure Monitor. Findings, scores, recommendations and forecasts are Microsoft's and are labelled that way. CloudLedger does not calculate its own.",
  },
  {
    q: "Why might some cloud data be unavailable?",
    a: "Usually for one of four reasons: the connection lacks a permission, the subscription type does not offer the data, the Microsoft service is not switched on, or Azure is limiting requests for a while. CloudLedger then shows the data as unavailable. It never shows it as zero or as healthy.",
  },
  {
    q: "What permissions are required to connect Azure?",
    a: (
      <>
        The Reader role on each subscription you want to see. If cost data stays unavailable, you
        can add Cost Management Reader. CloudLedger never needs Contributor or Owner. The{" "}
        <SiteLink href={`${TRUST_PATH}#permissions`} className={link}>
          security page
        </SiteLink>{" "}
        explains both roles.
      </>
    ),
  },
  {
    q: "How is customer data separated?",
    a: "Every record belongs to one organization. The database checks membership, role and client access each time data is read or changed, so one organization cannot reach the data of another. Automated tests try to do exactly that.",
  },
  {
    q: "How can I get started?",
    // A link to an element inside a closed answer opens it.
    id: "get-started",
    a: (
      <>
        Look around in the{" "}
        <SiteLink href="/demo" className={link}>
          demo
        </SiteLink>{" "}
        first. Then{" "}
        <SiteLink href="/signup" className={link}>
          create an account
        </SiteLink>
        , confirm your email address and set up two-step verification. Add your first client and
        connect its Azure tenant with an application that has the Reader role.
      </>
    ),
  },
];

/** Native disclosure elements: keyboard, screen reader and find-in-page support without script. */
export function Faq() {
  return (
    <Section id="faq" titleId="faq-title" tone="raised">
      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <h2
            id="faq-title"
            className="text-[clamp(1.875rem,1.35rem+2.1vw,3.125rem)] leading-[1.08] font-semibold tracking-[-0.025em]"
          >
            Questions, answered plainly
          </h2>
          <p className="mt-4 max-w-sm leading-relaxed text-muted-foreground">
            More about access and data protection is on the{" "}
            <SiteLink href={TRUST_PATH} className={link}>
              Security and trust
            </SiteLink>{" "}
            page. Your question is not here?{" "}
            <SiteLink href={CONTACT_PATH} className={link}>
              Contact us
            </SiteLink>
            .
          </p>
        </div>
        <div className="divide-y border-y">
          {QUESTIONS.map((item) => (
            // A link to an answer opens it in the browser before React starts.
            <details key={item.q} name="faq" className="group" suppressHydrationWarning>
              <summary className="flex cursor-pointer list-none items-center gap-6 rounded-md py-5 text-left transition-colors hover:text-primary [&::-webkit-details-marker]:hidden">
                <h3 className="flex-1 text-base font-medium sm:text-lg">{item.q}</h3>
                <Plus
                  aria-hidden
                  className="size-5 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45 motion-reduce:transition-none"
                />
              </summary>
              <p
                id={item.id}
                className="max-w-2xl scroll-mt-20 pr-8 pb-6 leading-relaxed text-muted-foreground fade-in motion-safe:group-open:animate-in motion-safe:group-open:duration-300"
              >
                {item.a}
              </p>
            </details>
          ))}
        </div>
      </div>
    </Section>
  );
}
