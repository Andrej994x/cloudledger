"use client";

import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SEVERITY_DOT } from "@/components/shared/severity-dot";
import { MultiFilter } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { PagedResults } from "@/components/shared/pagination";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox, Switch } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useClientMap, usePagedQuery, useRepoMutation, useRepoQuery } from "@/lib/data/hooks";
import { useHref, useWorkspace, useCan } from "@/lib/data/workspace-context";
import { StoredText } from "@/features/shared/read-details";
import { readableSummary } from "@/lib/domain/connection-state";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import { NOTIFICATION_PERMISSION } from "@/lib/domain/notification-access";
import {
  DEFERRED_NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  type AppNotification,
  type NotificationCategory,
  type NotificationPreference,
} from "@/lib/domain/types";
import { DETAILED_PAGE_SIZE } from "@/lib/use-page";
import { cn } from "@/lib/utils";

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  budget_threshold: "Budget thresholds",
  cost_anomaly: "Cost anomalies (no longer sent)",
  security_finding: "New critical or high findings",
  resource_health: "Resource health incidents",
  sync_failed: "Failed syncs",
  credential_expiring: "Connection credentials expiring",
  infrastructure_change: "New Azure subscriptions",
  recommendation: "New recommendations",
  monitor_alert: "Azure Monitor alerts, Sev0 and Sev1",
  app_credential_expiry: "Entra application credentials expiring",
  identity_alert: "Entra applications: last owner gone, high-impact permission granted",
};

export function NotificationsPage() {
  const href = useHref();
  const can = useCan();
  const clients = useClientMap();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  // Three lines for each notification, so ten of them fill a screen.
  const list = usePagedQuery(
    ["notifications", "page", unreadOnly, categories],
    (r, at) =>
      r.listNotifications({
        unreadOnly,
        categories: categories as NotificationCategory[],
        ...at,
      }),
    { pageSize: DETAILED_PAGE_SIZE },
  );
  // Counted by the database over all of the user's notifications, not over the page.
  const unread = useRepoQuery(["notifications", "unread"], (r) =>
    r.listNotifications({ unreadOnly: true, pageSize: 1 }),
  );
  const filtered = unreadOnly || categories.length > 0;
  const mark = useRepoMutation(
    (r, ids: readonly string[] | "all") => r.markNotificationsRead(ids),
    { invalidate: ["notifications"] },
  );

  return (
    <>
      <PageHeader
        scoped={false}
        title="Notifications"
        description="For the clients you can access."
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={!unread.data?.total || mark.isPending}
            onClick={() => mark.mutate("all")}
          >
            <CheckCheck aria-hidden /> Mark all read
          </Button>
        }
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>
              Inbox
              {unread.data ? (
                <span className="ml-2 font-normal text-muted-foreground">
                  {formatNumber(unread.data.total)} unread
                </span>
              ) : null}
            </CardTitle>
            <div className="flex flex-wrap items-center gap-3">
              <MultiFilter
                label="Category"
                options={[...NOTIFICATION_CATEGORIES, ...DEFERRED_NOTIFICATION_CATEGORIES]
                  .filter((c) => can(NOTIFICATION_PERMISSION[c]))
                  .map((c) => ({ value: c, label: NOTIFICATION_CATEGORY_LABELS[c] }))}
                selected={categories}
                onChange={setCategories}
              />
              <div className="flex items-center gap-2">
                <Checkbox
                  id="unread-only"
                  checked={unreadOnly}
                  onCheckedChange={(v) => setUnreadOnly(v === true)}
                />
                <Label htmlFor="unread-only" className="font-normal">
                  Unread only
                </Label>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {list.error ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : list.isLoading ? (
              <LoadingBlock rows={6} />
            ) : list.total === 0 ? (
              <EmptyState
                icon={Bell}
                title={filtered ? "No notifications match these filters" : "No notifications yet"}
              />
            ) : (
              <PagedResults
                pagination={list.pagination}
                busy={list.busy}
                label="Notifications"
                footerClassName="-mx-5 -mb-5 border-t px-5"
              >
                <ul className="divide-y">
                  {list.rows.map((n) => (
                    <NotificationRow
                      key={n.id}
                      n={n}
                      clientName={n.clientId ? clients.get(n.clientId)?.name : undefined}
                      href={n.linkPath ? href(n.linkPath) : null}
                      onRead={() => !n.readAt && mark.mutate([n.id])}
                    />
                  ))}
                </ul>
              </PagedResults>
            )}
          </CardContent>
        </Card>
        <PreferencesCard />
      </div>
    </>
  );
}

function NotificationRow({
  n,
  clientName,
  href,
  onRead,
}: {
  n: AppNotification;
  clientName?: string;
  href: string | null;
  onRead: () => void;
}) {
  const title = (
    <span className={cn(n.readAt ? "font-normal" : "font-semibold text-foreground")}>
      {n.title}
    </span>
  );
  // Read items are told apart by weight, not by fading: opacity pushed their secondary text
  // below the 4.5:1 contrast minimum (F-16).
  return (
    <li className="flex gap-3 py-2">
      <span
        aria-hidden
        className="mt-1.5 size-2 shrink-0 rounded-full"
        style={{ background: SEVERITY_DOT[n.severity] }}
      />
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {href ? (
            <Link href={href} onClick={onRead} className="hover:underline">
              {title}
            </Link>
          ) : (
            title
          )}
          {!n.readAt && <span className="sr-only">(unread)</span>}
        </div>
        {n.body && (
          <StoredText
            text={readableSummary(n.body)}
            original={n.body}
            title={n.title}
            className="text-xs text-muted-foreground"
          />
        )}
        <p className="text-xs text-muted-foreground">
          {NOTIFICATION_CATEGORY_LABELS[n.category]}
          {clientName && ` · ${clientName}`} ·{" "}
          <time dateTime={n.createdAt} title={formatDate(n.createdAt, { time: true })}>
            {relativeTime(n.createdAt)}
          </time>
        </p>
      </div>
      {!n.readAt && (
        <Button size="xs" variant="ghost" onClick={onRead} className="self-start">
          Mark read
        </Button>
      )}
    </li>
  );
}

function PreferencesCard() {
  const { mode } = useWorkspace();
  const can = useCan();
  // Only what this role can receive; a stored setting of another category stays as it is.
  const offered = NOTIFICATION_CATEGORIES.filter((c) => can(NOTIFICATION_PERMISSION[c]));
  const prefs = useRepoQuery(["notifications", "preferences"], (r) =>
    r.getNotificationPreferences(),
  );
  const save = useRepoMutation(
    (r, next: NotificationPreference[]) => r.saveNotificationPreferences(next),
    { success: "Preferences saved", invalidate: ["notifications"] },
  );
  const current = new Map((prefs.data ?? []).map((p) => [p.category, p]));
  const get = (c: NotificationCategory): NotificationPreference =>
    current.get(c) ?? { category: c, inApp: true, email: false };
  const update = (c: NotificationCategory, patch: Partial<NotificationPreference>) =>
    save.mutate(offered.map((cat) => (cat === c ? { ...get(cat), ...patch } : get(cat))));

  return (
    <Card className="h-fit">
      <CardHeader>
        <div>
          <CardTitle>How to notify you</CardTitle>
          <CardDescription>
            {mode === "demo"
              ? "Saved in this browser. The demo never sends email."
              : "Email needs a mail service set up by your CloudLedger operator."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {prefs.isLoading ? (
          <LoadingBlock rows={6} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="pb-2 text-left font-medium">
                  Category
                </th>
                <th scope="col" className="px-1.5 pb-2 font-medium whitespace-nowrap">
                  In app
                </th>
                <th scope="col" className="px-1.5 pb-2 font-medium whitespace-nowrap">
                  Email
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {offered.map((c) => {
                const p = get(c);
                return (
                  <tr key={c}>
                    <th scope="row" className="py-1.5 pr-2 text-left font-normal">
                      {NOTIFICATION_CATEGORY_LABELS[c]}
                    </th>
                    <td className="px-1.5 py-1.5 text-center">
                      <Switch
                        checked={p.inApp}
                        disabled={save.isPending}
                        onCheckedChange={(v) => update(c, { inApp: v })}
                        aria-label={`${NOTIFICATION_CATEGORY_LABELS[c]} in app`}
                      />
                    </td>
                    <td className="px-1.5 py-1.5 text-center">
                      <Switch
                        checked={p.email}
                        disabled={save.isPending}
                        onCheckedChange={(v) => update(c, { email: v })}
                        aria-label={`${NOTIFICATION_CATEGORY_LABELS[c]} by email`}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
