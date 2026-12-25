"use client";

import { ArrowLeft, Cloud, ContactRound } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const CHOICES = [
  {
    href: "/app/connections/new?type=azure",
    icon: Cloud,
    title: "Azure",
    optional: false,
    text: "Inventory, costs, security, monitoring and recommendations of the subscriptions you approve.",
    access: "Needs the Reader role on each subscription.",
  },
  {
    href: "/app/connections/new?type=graph",
    icon: ContactRound,
    title: "Microsoft Entra ID through Microsoft Graph",
    optional: true,
    text: "Users, groups, applications and the end dates of their credentials. Gives Azure role assignments readable names.",
    access: "Needs a separate application with admin consent for the whole tenant.",
  },
] as const;

/** Connections > Add connection: what to connect (plan 6.1). The two are independent. */
export function ChooseConnection() {
  return (
    <>
      <PageHeader
        title="Add connection"
        description="Two separate read-only connections. Azure works without Microsoft Graph."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections">
              <ArrowLeft aria-hidden /> Connections
            </Link>
          </Button>
        }
      />
      <ul className="grid max-w-3xl gap-4 sm:grid-cols-2">
        {CHOICES.map((c) => (
          <li key={c.title}>
            <Link
              href={c.href}
              className="flex h-full flex-col gap-2 rounded-lg border bg-card p-5 text-sm transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <c.icon aria-hidden className="size-5 text-muted-foreground" />
              <span className="flex flex-wrap items-center gap-2 font-semibold">
                {c.title} {c.optional && <Badge variant="muted">Optional</Badge>}
              </span>
              <span className="text-muted-foreground">{c.text}</span>
              <span className="text-xs text-muted-foreground">{c.access}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
