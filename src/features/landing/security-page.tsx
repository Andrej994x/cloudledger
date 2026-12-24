import { Check, Minus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Container, Section, SiteLink } from "./parts";
import { AccessTable } from "./sections";
import { SiteFrame } from "./site-frame";
import { CONTACT_PATH } from "./site-links";

/**
 * Public Security and trust page. Every statement is backed by code and tests listed in
 * docs/SECURITY_STANDARDS_MAPPING.md, which also says what must not be claimed here.
 */
const TOPICS: { id: string; title: string; lead: string; points?: string[]; body?: ReactNode }[] = [
  {
    id: "read-only",
    title: "Read-only access to Azure",
    lead: "CloudLedger cannot create, change or delete a cloud resource. That is a property of the software, not a setting.",
    points: [
      "Every request to Azure passes one check first. Anything that is not a read is refused before it is sent.",
      "Requests go only to Microsoft's management address. The two query services it uses, Resource Graph and Cost Management, only return data.",
      "CloudLedger reads configuration, costs, findings and health. It does not open the contents of your databases, storage accounts or key vaults.",
      "Statuses, owners, notes and budgets are kept in CloudLedger and never written back to Azure.",
    ],
  },
  {
    id: "permissions",
    title: "The permissions you grant",
    lead: "You register an application in the Azure tenant and decide which subscriptions it may read. You can take the access away in Azure at any time.",
    body: <Permissions />,
  },
  {
    id: "credentials",
    title: "Cloud credentials",
    lead: "The client secret of a connection is the most sensitive thing CloudLedger holds, so very little can reach it.",
    points: [
      "It is tested against Azure first. If the test fails, nothing is stored.",
      "It is encrypted with AES-256-GCM and bound to its connection, so a copy is useless for another one.",
      "It is kept in a part of the database that the application's data API cannot read.",
      "It is used only on the server and is never shown again, not even to an owner. Error messages and logs do not contain it.",
      "You can replace it, or revoke it. Revoking deletes the stored secret and stops the connection's synchronizations.",
    ],
  },
  {
    id: "separation",
    title: "Separation of organizations and clients",
    lead: "The rules are in the database itself. A mistake in a screen cannot open another organization's data.",
    points: [
      "Every table the application can reach has access rules for each row, tied to the organization the record belongs to.",
      "There are six roles: Owner, Administrator, Cloud Engineer, Finance, Security Analyst and Viewer.",
      "A member can see all clients or only the ones you choose.",
      "Automated tests sign in as each role and try to read, change, add and delete another organization's records. The attempts have to fail.",
    ],
  },
  {
    id: "sign-in",
    title: "Sign-in and sessions",
    lead: "Real cloud data needs two-step verification, for every role.",
    points: [
      "Without a code from an authenticator app, the database returns no real cloud data.",
      "Connections, credentials, roles and members can only be changed with a code entered in the last ten minutes.",
      "You can see your open sessions and end one or all of them. A session ends after seven days at the latest.",
    ],
  },
  {
    id: "audit",
    title: "Audit history",
    lead: "Administrative changes leave a record that cannot be edited in the application.",
    points: [
      "Recorded with person and time: members, roles, connections, monitored subscriptions, credentials, settings and exports.",
      "Security events of an account, such as wrong passwords and ended sessions, are shown to its holder.",
    ],
  },
  {
    id: "data",
    title: "The data CloudLedger keeps",
    lead: "Only what the product shows, and only for as long as your organization decides.",
    points: [
      "Activity events and metrics are reduced to the fields that are displayed.",
      "You set how long metrics, changes and notifications are kept. Azure activity events are deleted after 90 days.",
      "Data that Microsoft did not return is shown as unavailable, never as zero, healthy or compliant.",
      "The public demo runs in your browser on synthetic data. It holds no customer data.",
    ],
  },
];

const NOT_CLAIMED = [
  "CloudLedger holds no security certification or attestation, such as ISO/IEC 27001 or SOC 2.",
  "There has been no independent audit or penetration test yet.",
  "We do not declare compliance with a standard or with the GDPR. That also depends on hosting, contracts and working procedures, not only on software.",
  "The Privacy Policy and the Terms of Service are drafts that await legal review.",
  "No software removes every risk. Give the connection only the access it needs, and review it from time to time.",
];

export function SecurityPage() {
  return (
    <SiteFrame>
      <Section
        titleId="trust-title"
        tone="dark"
        className="grid items-center gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:py-24"
      >
        <div>
          <h1
            id="trust-title"
            className="text-[clamp(2.5rem,1.7rem+3.4vw,4.5rem)] leading-[1.03] font-semibold tracking-[-0.035em] text-white"
          >
            Security and trust
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-pretty text-sidebar-foreground sm:text-xl">
            You give CloudLedger a view into a client&apos;s cloud. This page explains what it can
            see, how that access is protected and what we do not claim.
          </p>
        </div>
        <AccessTable />
      </Section>
      <Container className="grid gap-x-16 py-16 sm:py-20 lg:grid-cols-[14rem_minmax(0,1fr)] lg:py-24">
        <nav aria-label="On this page" className="mb-12 lg:sticky lg:top-24 lg:mb-0 lg:self-start">
          <h2 className="text-sm font-semibold">On this page</h2>
          <ul className="mt-3 grid border-l text-sm sm:grid-cols-2 lg:grid-cols-1">
            {[...TOPICS, { id: "not-claimed", title: "What we do not claim" }].map((t) => (
              <li key={t.id}>
                <a
                  href={`#${t.id}`}
                  className="-ml-px flex min-h-9 items-center border-l border-transparent py-1.5 pl-4 leading-snug text-muted-foreground transition-colors hover:border-primary hover:text-foreground pointer-coarse:min-h-11"
                >
                  {t.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="max-w-3xl min-w-0">
          {TOPICS.map((t) => (
            <Topic key={t.id} {...t}>
              {t.body ?? <Points icon={Check} items={t.points ?? []} />}
            </Topic>
          ))}
          <Topic
            id="not-claimed"
            title="What we do not claim"
            lead="The practices above follow recognized principles: least privilege, separation of customers, encryption and accountability. That is not the same as a certificate."
          >
            <Points icon={Minus} items={NOT_CLAIMED} />
            <p className="mt-6 text-[15px] text-muted-foreground">
              Read the drafts:{" "}
              <Link href="/privacy" className="text-primary underline underline-offset-4">
                Privacy Policy
              </Link>{" "}
              and{" "}
              <Link href="/terms" className="text-primary underline underline-offset-4">
                Terms of Service
              </Link>
              .
            </p>
          </Topic>
          <div className="mt-14 flex flex-wrap items-center gap-3 border-t pt-10">
            <Button asChild className="h-12 px-6 text-base">
              <SiteLink href={CONTACT_PATH}>Ask us a question</SiteLink>
            </Button>
            <Button asChild variant="outline" className="h-12 px-6 text-base">
              <SiteLink href="/#faq">Read the FAQ</SiteLink>
            </Button>
          </div>
        </div>
      </Container>
    </SiteFrame>
  );
}

function Topic({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="border-t py-12 first:border-0 first:pt-0"
    >
      <h2
        id={`${id}-title`}
        className="text-2xl font-semibold tracking-[-0.02em] text-balance sm:text-3xl"
      >
        {title}
      </h2>
      <p className="mt-3 text-lg leading-relaxed text-pretty text-muted-foreground">{lead}</p>
      <div className="mt-6">{children}</div>
    </section>
  );
}

function Points({ icon: Icon, items }: { icon: typeof Check; items: string[] }) {
  return (
    <ul className="grid gap-3.5 leading-relaxed">
      {items.map((text) => (
        <li key={text} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-3">
          <Icon aria-hidden className="mt-1 size-5 text-primary" />
          {text}
        </li>
      ))}
    </ul>
  );
}

const ROLES = [
  {
    role: "Reader",
    needed: "Required",
    why: "On each subscription you want to see. It reads resources and their configuration, and changes nothing.",
  },
  {
    role: "Cost Management Reader",
    needed: "Optional",
    why: "Only if cost data stays unavailable with Reader. Microsoft also lets this role open support tickets. CloudLedger does not use that.",
  },
  {
    role: "Contributor, Owner",
    needed: "Never",
    why: "CloudLedger does not need them. Please do not grant them.",
  },
];

function Permissions() {
  return (
    <dl className="overflow-hidden rounded-xl border bg-card">
      {ROLES.map((r) => (
        <div
          key={r.role}
          className="grid gap-x-6 gap-y-1.5 border-b p-5 last:border-0 sm:grid-cols-[12rem_minmax(0,1fr)]"
        >
          <dt className="font-medium">
            {r.role}
            <span className="block text-sm font-normal text-primary">{r.needed}</span>
          </dt>
          <dd className="text-[15px] leading-relaxed text-muted-foreground">{r.why}</dd>
        </div>
      ))}
    </dl>
  );
}
