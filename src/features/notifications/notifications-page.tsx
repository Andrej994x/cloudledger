"use client";

import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SEVERITY_DOT } from "@/components/shared/severity-dot";
import { MultiFilter } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox, Switch } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useClientMap, useRepoMutation, useRepoQuery } from "@/lib/data/hooks";
import { useHref, useWorkspace } from "@/lib/data/workspace-context";
import { StoredText } from "@/features/shared/read-details";
import { readableSummary } from "@/lib/domain/connection-state";
import { formatDate, relativeTime } from "@/lib/domain/format";
import {
  DEFERRED_NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  type AppNotification,
  type NotificationCategory,
  type NotificationPreference,
} from "@/lib/domain/types";
import { cn } from "@/lib/utils";

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  budget_threshold: "Budget thresholds",
  cost_anomaly: "Cost anomaly (retired CloudLedger check)",
  security_finding: "New critical or high security findings",
  resource_health: "Resource health incidents",
  sync_failed: "Failed synchronizations",
  credential_expiring: "Expiring credentials of CloudLedger connections",
  infrastructure_change: "New Azure subscriptions found",
  recommendation: "New recommendations",
  monitor_alert: "Azure Monitor alerts fired (Microsoft severity Sev0 or Sev1)",
  app_credential_expiry: "Expiring application credentials (Microsoft Entra ID)",
};

export function NotificationsPage() {
  const href = useHref();
  const clients = useClientMap();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  const list = useRepoQuery(["notifications", "page", unreadOnly], (r) =>
    r.listNotifications({ unreadOnly, limit: 200 }),
  );
  const mark = useRepoMutation(
    (r, ids: readonly string[] | "all") => r.markNotificationsRead(ids),
    { invalidate: ["notifications"] },
  );
  const rows = (list.data ?? []).filter(
    (n) => categories.length === 0 || categories.includes(n.category),
  );
  const unread = (list.data ?? []).filter((n) => !n.readAt).length;

  return (
    <>
      <PageHeader
        scoped={false}
        title="Notifications"
        description="Alerts about budgets, security, health, synchronization and credentials. Only clients you can access are included."
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={unread === 0 || mark.isPending}
            onClick={() => mark.mutate("all")}
          >
            <CheckCheck aria-hidden /> Mark all read
          </Button>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>Inbox</CardTitle>
            <div className="flex flex-wrap items-center gap-3">
              <MultiFilter
                label="Category"
                options={[...NOTIFICATION_CATEGORIES, ...DEFERRED_NOTIFICATION_CATEGORIES].map(
                  (c) => ({
                    value: c,
                    label: NOTIFICATION_CATEGORY_LABELS[c],
                  }),
                )}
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
            ) : rows.length === 0 ? (
              <EmptyState icon={Bell} title="Nothing here" description="You're all caught up." />
            ) : (
              <ul className="divide-y">
                {rows.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    clientName={n.clientId ? clients.get(n.clientId)?.name : undefined}
                    href={n.linkPath ? href(n.linkPath) : null}
                    onRead={() => !n.readAt && mark.mutate([n.id])}
                  />
                ))}
              </ul>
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
    <li className="flex gap-3 py-3">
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
            className="mt-0.5 text-muted-foreground"
          />
        )}
        <p className="mt-1 text-xs text-muted-foreground">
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
    save.mutate(
      NOTIFICATION_CATEGORIES.map((cat) => (cat === c ? { ...get(cat), ...patch } : get(cat))),
    );

  return (
    <Card className="h-fit">
      <CardHeader>
        <div>
          <CardTitle>Delivery preferences</CardTitle>
          <CardDescription>
            {mode === "demo"
              ? "Saved in this browser. The demo never sends email."
              : "Email alerts are sent by the CloudLedger worker through the configured email transport, only while you still have access to what they concern. Until a production provider is configured at deployment, they are written to a local outbox or the server console."}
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
                <th scope="col" className="pb-2 font-medium">
                  In app
                </th>
                <th scope="col" className="pb-2 font-medium">
                  Email
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {NOTIFICATION_CATEGORIES.map((c) => {
                const p = get(c);
                return (
                  <tr key={c}>
                    <th scope="row" className="py-2 pr-2 text-left font-normal">
                      {NOTIFICATION_CATEGORY_LABELS[c]}
                    </th>
                    <td className="py-2 text-center">
                      <Switch
                        checked={p.inApp}
                        disabled={save.isPending}
                        onCheckedChange={(v) => update(c, { inApp: v })}
                        aria-label={`${NOTIFICATION_CATEGORY_LABELS[c]} in app`}
                      />
                    </td>
                    <td className="py-2 text-center">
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
