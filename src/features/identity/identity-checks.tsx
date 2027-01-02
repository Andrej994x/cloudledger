"use client";

import Link from "next/link";
import { useRepoQuery, useDirectoryTitle } from "@/lib/data/hooks";
import { useCan, useHref } from "@/lib/data/workspace-context";
import {
  checkCountText,
  checkHref,
  checkResult,
  CHECK_TEXT,
  DIRECTORY_CHECKS,
} from "@/lib/domain/directory-findings";
import type { GraphConnection } from "@/lib/domain/types";
import { cn } from "@/lib/utils";

/** The numbers of the identity checks, for a reader who may see them. */
export function useDirectoryChecks(clientId: string | null) {
  const allowed = useCan()("identity.view");
  return useRepoQuery(["directory", "checks", clientId], (r) => r.directoryChecks(clientId), {
    enabled: allowed,
  });
}

/**
 * What stands out in one directory, each with its number and what the number covers. A check that
 * found nothing keeps its line: "0" after a complete read is an answer, "Unknown" is another one.
 */
export function ChecksList({
  connection: c,
  checks,
}: {
  connection: GraphConnection;
  checks: ReturnType<typeof useDirectoryChecks>;
}) {
  const title = useDirectoryTitle();
  const href = useHref();
  const n = checks.data?.get(c.id);
  if (checks.isError)
    return <p className="text-xs text-muted-foreground">The checks could not be loaded.</p>;
  if (!n)
    return <p className="text-xs text-muted-foreground">{checks.data ? "Unknown" : "Loading…"}</p>;
  return (
    <ul className="grid gap-1 text-sm" aria-label={`Checks of ${title(c)}`}>
      {DIRECTORY_CHECKS.map((check) => {
        const r = checkResult(check, c, n);
        return (
          <li key={check} data-testid={`check-${check}`}>
            <span className="flex items-baseline justify-between gap-3">
              {r.count ? (
                <Link
                  href={href(checkHref(check, c.id))}
                  className="min-w-0 font-medium text-primary hover:underline"
                >
                  {CHECK_TEXT[check].label}
                </Link>
              ) : (
                <span className="min-w-0 text-muted-foreground">{CHECK_TEXT[check].label}</span>
              )}
              <span
                className={cn(
                  "shrink-0 text-right tabular-nums",
                  r.count ? "font-medium" : "text-xs text-muted-foreground",
                )}
              >
                {checkCountText(r)}
              </span>
            </span>
            {r.text && <span className="block text-xs text-muted-foreground">{r.text}</span>}
          </li>
        );
      })}
    </ul>
  );
}
