"use client";

import Link from "next/link";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { DEFAULT_CREDENTIAL_ALERT_DAYS } from "@/lib/domain/directory";
import { formatDate } from "@/lib/domain/format";
import { isGraph } from "@/lib/domain/shared-application";
import type { Connection, GraphConnection } from "@/lib/domain/types";
import { Notice } from "./service-row";

type AnyConnection = Connection | GraphConnection;

/**
 * The end date of the stored credential. Its only source is the date a person may enter with the
 * secret. It is never taken from the application's secrets in Microsoft Entra ID: CloudLedger
 * stores the value without its key id, Microsoft lists key ids and dates without the value, so
 * nothing certain connects the two, also when the application has a single secret.
 */
export function credentialExpiryText(
  c: Pick<AnyConnection, "authMethod" | "credentialExpiresAt" | "isSynthetic" | "status">,
): string {
  if (c.credentialExpiresAt) return formatDate(c.credentialExpiresAt);
  if (c.isSynthetic || c.authMethod !== "service_principal") return "Not applicable";
  return c.status === "disabled" ? "No secret stored" : "Not known";
}

/** Only when the entered date is near or past; the details always show what is known. */
export function CredentialNotice({ connection: c }: { connection: AnyConnection }) {
  const now = useNow();
  const { organization } = useWorkspace();
  if (!c.credentialExpiresAt || c.status === "disabled") return null;
  const days = (Date.parse(c.credentialExpiresAt) - now.getTime()) / 86_400_000;
  if (days >= (organization.settings.credential_alert_days ?? DEFAULT_CREDENTIAL_ALERT_DAYS))
    return null;
  return (
    <Notice tone={days < 0 ? "danger" : "warning"} data-testid="credential-notice">
      {days < 0 ? "Secret expired" : "Secret expires"} {formatDate(c.credentialExpiresAt)}
    </Notice>
  );
}

/** The date with where it comes from, or why it is not known and where the dates can be read. */
export function CredentialExpiry({
  connection: c,
  partner,
}: {
  connection: AnyConnection;
  partner: AnyConnection | null | undefined;
}) {
  const can = useCan();
  const href = useHref();
  const text = credentialExpiryText(c);
  const graph = [c, partner].find((x): x is GraphConnection => !!x && isGraph(x));
  const read = graph?.capabilities.directory_applications?.lastCompleteAt;
  return (
    <div data-testid="credential-expiry">
      <p>{text}</p>
      {c.credentialExpiresAt && !c.isSynthetic && (
        <p className="text-xs text-muted-foreground">
          Entered in CloudLedger with the secret, not confirmed by Microsoft.
        </p>
      )}
      {text === "Not known" && (
        <p className="text-xs text-muted-foreground">
          No date was entered with the secret, and CloudLedger cannot tell which secret of the
          application it uses: it stores the value, while Microsoft lists only names, IDs and dates.{" "}
          {graph && read && c.applicationId && can("identity.view") && (
            <Link
              href={href(
                `/identity?tab=applications&connection=${graph.id}&q=${encodeURIComponent(c.applicationId)}`,
              )}
              className="font-medium text-primary hover:underline"
            >
              See all secrets of this application
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
