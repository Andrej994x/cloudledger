"use client";

import { ArrowLeft, Cloud, ContactRound, KeyRound, KeySquare } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * Connections > Add connection: one App Registration for Azure and Microsoft Graph, or one for
 * each (GR-11). Azure and Graph are independent either way, and each works without the other.
 */
export function ChooseConnection() {
  return (
    <>
      <PageHeader
        title="Add connection"
        description="Read-only access to Azure and, optionally, to Microsoft Entra ID through Microsoft Graph. Azure works without Microsoft Graph."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections">
              <ArrowLeft aria-hidden /> Connections
            </Link>
          </Button>
        }
      />
      <ul className="grid max-w-4xl gap-4 md:grid-cols-2">
        <Choice
          icon={<KeySquare aria-hidden className="size-5 text-muted-foreground" />}
          title="Two App Registrations"
          note={<Badge variant="muted">Best separation</Badge>}
          facts={[
            ["Setup", "One application and one secret for Azure, another pair for Microsoft Graph"],
            ["If a secret is exposed", "Only the service it belongs to is affected"],
            ["Choose it", "To keep Azure and the directory apart, or to connect only one of them"],
          ]}
        >
          <Button asChild size="sm">
            <Link href="/app/connections/new?type=azure">
              <Cloud aria-hidden /> Connect Azure
            </Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/app/connections/new?type=graph">
              <ContactRound aria-hidden /> Connect Microsoft Graph
            </Link>
          </Button>
        </Choice>
        <Choice
          icon={<KeyRound aria-hidden className="size-5 text-muted-foreground" />}
          title="One App Registration"
          note={<Badge variant="muted">Less to set up</Badge>}
          facts={[
            ["Setup", "One application and one secret, also one that is already connected"],
            ["If a secret is exposed", "Azure and Microsoft Graph are both affected"],
            ["Choose it", "When one shared identity is acceptable for this client"],
          ]}
        >
          <Button asChild size="sm">
            <Link href="/app/connections/new?type=shared">
              <KeyRound aria-hidden /> Use one application
            </Link>
          </Button>
        </Choice>
      </ul>
      <p className="mt-4 max-w-4xl text-sm text-muted-foreground">
        Both ways need the same two approvals in Microsoft: an Azure role on each subscription, and
        for Microsoft Graph application permissions with admin consent for the whole tenant. One
        never includes the other.
      </p>
    </>
  );
}

function Choice({
  icon,
  title,
  note,
  facts,
  children,
}: {
  icon: ReactNode;
  title: string;
  note: ReactNode;
  facts: [string, string][];
  children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-5 text-sm">
      {icon}
      <h2 className="flex flex-wrap items-center gap-2 font-semibold">
        {title} {note}
      </h2>
      <dl className="grid flex-1 content-start gap-2">
        {facts.map(([label, text]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">{children}</div>
    </li>
  );
}
