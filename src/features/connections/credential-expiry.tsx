"use client";

import Link from "next/link";
import { useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { DEFAULT_CREDENTIAL_ALERT_DAYS } from "@/lib/domain/directory";
import { formatDate } from "@/lib/domain/format";
import { objectHref } from "@/lib/domain/directory-findings";
import { isGraph, sameStoredSecret } from "@/lib/domain/shared-application";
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

/**
 * Only when an end is near or past; the details always show what is known. The entered date comes
 * first. Without one, the only certain day is the one on which the last secret of the application
 * ends (F-03). One secret for both services is said once, at Azure (L-08).
 */
export function CredentialNotice({
  connection: c,
  partner,
  lastSecretEnd,
}: {
  connection: AnyConnection;
  partner?: AnyConnection | null;
  /** From `ownSecretsEnd`. */
  lastSecretEnd?: string | null;
}) {
  const now = useNow();
  const { organization } = useWorkspace();
  if (c.status === "disabled") return null;
  const until = organization.settings.credential_alert_days ?? DEFAULT_CREDENTIAL_ALERT_DAYS;
  const days = (at: string) => (Date.parse(at) - now.getTime()) / 86_400_000;
  const shared = sameStoredSecret(c, partner);
  if (c.credentialExpiresAt && days(c.credentialExpiresAt) < until) {
    if (shared && isGraph(c)) return null;
    const expired = days(c.credentialExpiresAt) < 0;
    return (
      <Notice tone={expired ? "danger" : "warning"} data-testid="credential-notice">
        {shared ? "Secret for Azure and Microsoft Graph" : "Secret"}{" "}
        {expired ? "expired" : "expires"} {formatDate(c.credentialExpiresAt)}
      </Notice>
    );
  }
  if (!lastSecretEnd || c.credentialExpiresAt || (partner && isGraph(c))) return null;
  return (
    <Notice tone={days(lastSecretEnd) < 0 ? "danger" : "warning"} data-testid="credential-notice">
      {days(lastSecretEnd) < 0
        ? "Every secret of its application in Microsoft Entra ID has expired"
        : `Every secret of its application ends by ${formatDate(lastSecretEnd)}`}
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
          application it uses: it stores the value, while Microsoft lists only names, IDs and dates.
        </p>
      )}
      {graph && read && c.applicationId && c.status !== "disabled" && can("identity.view") && (
        <OwnSecrets directory={graph} applicationId={c.applicationId} readAt={read} />
      )}
    </div>
  );
}

/** The secrets Microsoft lists for the application, without saying which one is stored (L-03). */
function OwnSecrets({
  directory,
  applicationId,
  readAt,
}: {
  directory: GraphConnection;
  applicationId: string;
  readAt: string;
}) {
  const href = useHref();
  const found = useRepoQuery(["directory", "own-application", directory.id, applicationId], (r) =>
    r.searchDirectory({
      connectionId: directory.id,
      type: "application",
      search: applicationId,
      pageSize: 5,
    }),
  );
  const app = found.data?.rows.find((o) => o.appId?.toLowerCase() === applicationId.toLowerCase());
  if (!found.isSuccess) return null;
  const secrets = (app?.credentials ?? [])
    .filter((k) => k.kind === "secret" && !k.notReturnedSince)
    .sort((a, b) => (a.endAt ?? "9").localeCompare(b.endAt ?? "9"));
  const day = formatDate(readAt);
  return (
    <div className="mt-1.5 grid gap-1 text-xs text-muted-foreground" data-testid="own-secrets">
      {!app ? (
        <p>The app registration was not among those Microsoft returned on {day}.</p>
      ) : (
        <>
          <p>
            {!app.properties.secretsReturned
              ? `Microsoft left out the secrets of this application on ${day}.`
              : secrets.length === 0
                ? `Microsoft listed no secret of this application on ${day}.`
                : `Secrets Microsoft listed on ${day}${secrets.length > 1 ? ", one of them can be the stored one" : ""}:`}
          </p>
          {secrets.length > 0 && (
            <ul className="grid gap-0.5">
              {secrets.map((k) => (
                <li
                  key={k.keyId ?? `${k.displayName} ${k.endAt}`}
                  className="flex flex-wrap justify-between gap-x-3"
                >
                  <span className="wrap-anywhere">{k.displayName ?? "Without a name"}</span>
                  <span className="tabular-nums">
                    {k.endAt ? `ends ${formatDate(k.endAt)}` : "no end date"}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link
            href={href(
              objectHref({
                type: "application",
                connectionId: directory.id,
                objectId: app.objectId,
              }),
            )}
            className="font-medium text-primary hover:underline"
          >
            Open the application in Identity
          </Link>
        </>
      )}
    </div>
  );
}
