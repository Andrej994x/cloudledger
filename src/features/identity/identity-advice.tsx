"use client";

import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useClientName, useDirectoryTitle } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import {
  checkCountText,
  checkHref,
  CHECK_TEXT,
  DIRECTORY_CHECKS,
} from "@/lib/domain/directory-findings";
import { formatNumber } from "@/lib/domain/format";
import {
  DirectoriesState,
  DocsLink,
  useCheckedDirectories,
  WholeTenantNote,
} from "./identity-findings";

/**
 * What can be done about the identity checks (Recommendations): one advice per check with the
 * directories it applies to. The applications themselves are listed once, in Security.
 */
export function IdentityAdvice() {
  const title = useDirectoryTitle();
  const d = useCheckedDirectories();
  const href = useHref();
  const clientName = useClientName();
  const state = DirectoriesState({ of: d });
  if (state) return state;
  const advice = DIRECTORY_CHECKS.map((check) => ({
    check,
    found: d.results(check).filter((r) => r.result.count),
  })).filter((a) => a.found.length);
  const unread = d.directories.filter((c) =>
    DIRECTORY_CHECKS.some((check) => {
      const r = d.results(check, c.id)[0];
      return r?.result.complete !== true || r.old;
    }),
  );
  return (
    <>
      <WholeTenantNote />
      <p className="mb-4 max-w-4xl text-sm text-muted-foreground">
        Steps CloudLedger suggests for facts in Microsoft Entra ID, with Microsoft&apos;s guidance.
        They are not Azure Advisor recommendations. CloudLedger changes nothing.
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        {advice.map(({ check, found }) => (
          <Card key={check} data-testid={`advice-${check}`}>
            <CardHeader>
              <CardTitle>{CHECK_TEXT[check].label}</CardTitle>
            </CardHeader>
            <CardContent className="grid content-start gap-3 text-sm">
              <p>
                {CHECK_TEXT[check].advice} <DocsLink href={CHECK_TEXT[check].docs} />
              </p>
              <ul className="divide-y rounded-lg border">
                {found.map(({ connection: c, result }) => (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-3 py-2"
                  >
                    <span className="min-w-0 wrap-anywhere">
                      {title(c)}
                      {!d.clientId && (
                        <span className="text-muted-foreground"> · {clientName(c.clientId)}</span>
                      )}
                    </span>
                    <Link
                      href={href(checkHref(check, c.id))}
                      className="font-medium text-primary hover:underline"
                      aria-label={`${checkCountText(result)} in ${title(c)}: ${CHECK_TEXT[check].label}`}
                    >
                      {checkCountText(result)}
                    </Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>
      {!advice.length && (
        <p className="text-sm text-muted-foreground">
          {unread.length
            ? "Nothing stands out in what was read so far."
            : "Nothing stands out: every application of the connected directories was read."}
        </p>
      )}
      {unread.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          Data of {unread.map(title).join(", ")} is incomplete or not current. Security, Identity
          checks says what is missing.
        </p>
      )}
    </>
  );
}

/**
 * How applications are looked after, per directory (Governance). CloudLedger's own numbers from
 * complete answers; Microsoft's compliance data is in the tabs beside it.
 */
export function IdentityGovernance() {
  const title = useDirectoryTitle();
  const d = useCheckedDirectories();
  const href = useHref();
  const clientName = useClientName();
  const state = DirectoriesState({ of: d });
  if (state) return state;
  return (
    <>
      <WholeTenantNote />
      <p className="mb-4 max-w-4xl text-sm text-muted-foreground">
        CloudLedger&apos;s checks of applications in Microsoft Entra ID, from complete reads only.
        This is not Azure Policy compliance.
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        {d.directories.map((c) => {
          const n = d.numbers(c.id);
          // Usually the same sentence for every check, so it stands once.
          const old = [
            ...new Set(DIRECTORY_CHECKS.map((check) => d.results(check, c.id)[0]?.old)),
          ].filter((text) => !!text);
          const several = n ? Math.max(0, n.ownersRead - n.noOwner - n.oneOwner) : 0;
          const owners: [string, number][] = n
            ? [
                ["Two or more owners", several],
                ["One owner", n.oneOwner],
              ]
            : [];
          return (
            <Card key={c.id} data-testid={`governance-${c.id}`}>
              <CardHeader>
                <CardTitle className="wrap-anywhere">
                  {!d.clientId && `${clientName(c.clientId)} · `}
                  {title(c)}
                </CardTitle>
              </CardHeader>
              <CardContent className="grid content-start gap-1.5 text-sm">
                {old.map((text) => (
                  <p key={text} className="text-xs text-warning">
                    {text}
                  </p>
                ))}
                {DIRECTORY_CHECKS.map((check) => {
                  const r = d.results(check, c.id)[0]?.result;
                  return (
                    <Line
                      key={check}
                      label={CHECK_TEXT[check].label}
                      value={r ? checkCountText(r) : "Unknown"}
                      note={r?.text}
                      href={r?.count ? href(checkHref(check, c.id)) : null}
                    />
                  );
                })}
                {n && n.ownersRead > 0 && (
                  <>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Owners of the {formatNumber(n.ownersRead)} app registrations that were read
                    </p>
                    {owners.map(([label, value]) => (
                      <Line key={label} label={label} value={formatNumber(value)} />
                    ))}
                  </>
                )}
                {n && n.federatedRead > 0 && (
                  <Line
                    label="App registrations with a federated credential"
                    value={formatNumber(n.federated)}
                    note={
                      n.federatedRead < n.applications
                        ? `Known for ${formatNumber(n.federatedRead)} of ${formatNumber(n.applications)}.`
                        : null
                    }
                  />
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </>
  );
}

function Line({
  label,
  value,
  note,
  href,
}: {
  label: string;
  value: string;
  note?: string | null;
  href?: string | null;
}) {
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3">
        {href ? (
          <Link href={href} className="min-w-0 font-medium text-primary hover:underline">
            {label}
          </Link>
        ) : (
          <span className="min-w-0">{label}</span>
        )}
        <span className="shrink-0 text-right tabular-nums">{value}</span>
      </p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}
