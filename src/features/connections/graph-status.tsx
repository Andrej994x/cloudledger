"use client";

import { Badge } from "@/components/ui/badge";
import {
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_OBJECT_TYPES,
  joinNames,
  PERMISSION_CHECK_LIMIT,
  writePermissionMessage,
  writeUncertain,
  type DirectoryCapabilities,
  type PermissionCheck,
} from "@/lib/domain/directory";
import { formatDate } from "@/lib/domain/format";
import { CAPABILITY_STATE } from "./capability-status";

/** Result of the connect-time check, one row per list. */
export function GraphCheckList({ capabilities }: { capabilities: DirectoryCapabilities }) {
  return (
    <ul className="grid gap-2" aria-label="Access per list">
      {DIRECTORY_OBJECT_TYPES.map((t) => {
        const cap = capabilities[CAPABILITY_OF_TYPE[t]];
        const [label, Icon, color] = CAPABILITY_STATE[cap?.status ?? "unknown"];
        return (
          <li key={t} className="flex items-start gap-2" data-testid={`check-${t}`}>
            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${color}`} />
            <div className="min-w-0">
              <p>
                {DIRECTORY_LABEL[t]} <span className="text-muted-foreground">· {label}</span>
              </p>
              {cap?.message && <p className="text-xs text-muted-foreground">{cap.message}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const RESULT_TITLE = {
  read_only: "Only read permissions found",
  unclear: "Some permissions could not be classified",
  write: "Permissions that allow changes",
  not_checked: "Not checked",
} as const;

/** What the check of the application's own permissions established, and what it cannot see. */
export function PermissionCheckView({ check }: { check: PermissionCheck | null }) {
  return (
    <section aria-label="Permissions of the application" className="grid gap-1.5 text-sm">
      <h3 className="font-medium">Permissions of the application</h3>
      {!check ? (
        <p className="text-xs text-muted-foreground">Not checked yet.</p>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                check.result === "read_only"
                  ? "success"
                  : check.result === "write"
                    ? "danger"
                    : check.result === "unclear"
                      ? "warning"
                      : "muted"
              }
              data-testid="permission-check"
            >
              {check.result === "write" && writeUncertain(check.write)
                ? "Possibly permissions that allow changes"
                : RESULT_TITLE[check.result]}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {formatDate(check.checkedAt, { time: true })} UTC
            </span>
          </p>
          <ul className="grid gap-1 text-xs text-muted-foreground [&_li]:wrap-anywhere">
            {check.result === "write" && <li>{writePermissionMessage(check.write)}</li>}
            {check.result === "not_checked" && (
              <li>
                Microsoft did not return the application&apos;s permissions. This needs
                Application.Read.All. Whether it can change anything is unknown.
              </li>
            )}
            {check.unclear.length > 0 && (
              <li>
                Not certain that these only read: {joinNames(check.unclear)}. Microsoft&apos;s
                published name does not settle it. Remove them if they are not needed.
              </li>
            )}
            {check.extraRead.length > 0 && (
              <li>
                Read permissions CloudLedger does not use: {joinNames(check.extraRead)}. You can
                remove them.
              </li>
            )}
            {check.missing.length > 0 && <li>Missing: {joinNames(check.missing)}.</li>}
            <li>{PERMISSION_CHECK_LIMIT}</li>
          </ul>
        </>
      )}
    </section>
  );
}
