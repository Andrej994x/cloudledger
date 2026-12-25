"use client";

import Link from "next/link";
import { ConnectionStatusBadge } from "@/components/shared/badges";
import { Button } from "@/components/ui/button";
import { useHref } from "@/lib/data/workspace-context";
import { writePermissionMessage } from "@/lib/domain/directory";
import { isGraph } from "@/lib/domain/shared-application";
import type { Connection, GraphConnection } from "@/lib/domain/types";

type AnyConnection = Connection | GraphConnection;

/** The wizard that adds or resumes the other service with the secret of `sourceId`. */
export const sharedWizardPath = (sourceId: string) =>
  `/connections/new?type=shared&source=${sourceId}`;

/**
 * Which application a connection uses and what else that application serves (GR-11). `partner` is
 * null when there is none and undefined when it is not known (yet).
 */
export function ApplicationSection({
  connection: c,
  partner,
  separate,
  manageable,
}: {
  connection: AnyConnection;
  partner: AnyConnection | null | undefined;
  /** The other service of this client and tenant is connected through another application. */
  separate: boolean;
  manageable: boolean;
}) {
  const href = useHref();
  if (c.authMethod !== "service_principal" || c.isSynthetic) return null;
  const [own, other] = isGraph(c) ? ["Microsoft Graph", "Azure"] : ["Azure", "Microsoft Graph"];
  const write =
    partner && isGraph(partner) && partner.permissionCheck?.result === "write"
      ? partner.permissionCheck.write
      : null;
  const on = c.status !== "disabled";
  const partnerOn = !!partner && partner.status !== "disabled";
  return (
    <section aria-label="App Registration" className="grid gap-2">
      <h3 className="font-medium">App Registration</h3>
      {partner === undefined ? (
        <p className="text-xs text-muted-foreground">
          Whether this application also serves {other} could not be read.
        </p>
      ) : !partner ? (
        <p className="text-xs text-muted-foreground">
          {separate
            ? `Two App Registrations: this one serves only ${own}. ${other} of this client uses another application and another secret.`
            : `This application serves only ${own}. ${other} is not connected for this tenant.`}
        </p>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2 text-xs">
            <span>
              One App Registration, also used by{" "}
              <Link
                href={href(`/connections?connection=${partner.id}`)}
                className="font-medium text-primary hover:underline"
              >
                {partner.displayName}
              </Link>{" "}
              ({other})
            </span>
            <ConnectionStatusBadge status={partner.status} />
          </p>
          <p className="text-xs text-muted-foreground">
            {on && partnerOn
              ? "Status, data and synchronizations are separate; the identity is not. Whoever obtains the secret can use everything approved for either service, and an expired secret stops both."
              : on
                ? `${other} is disconnected. ${own} continues.`
                : partnerOn
                  ? `${own} is disconnected. ${other} continues with the same application.`
                  : "Both are disconnected. Replace the secret of one of them, then reconnect the other one."}
          </p>
        </>
      )}
      {write && (
        <p className="rounded-md border border-danger/30 bg-danger/5 p-2 text-xs text-danger">
          {writePermissionMessage(write)} The secret stored for Azure belongs to the same
          application.
        </p>
      )}
      {manageable && partner !== undefined && on && !partnerOn && !separate && (
        <div>
          <Button size="sm" variant="outline" asChild>
            <Link href={href(sharedWizardPath(c.id))}>
              {partner ? `Reconnect ${other}` : `Add ${other} with this application`}
            </Link>
          </Button>
        </div>
      )}
    </section>
  );
}
