"use client";

import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SEVERITY_DOT } from "@/components/shared/severity-dot";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useRepoMutation, useRepoQuery } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import { relativeTime } from "@/lib/domain/format";
import { cn } from "@/lib/utils";

export function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const href = useHref();
  const recent = useRepoQuery(["notifications", "recent"], (r) =>
    r.listNotifications({ pageSize: 8 }),
  );
  const unread = useRepoQuery(["notifications", "unread"], (r) =>
    r.listNotifications({ unreadOnly: true, pageSize: 1 }),
  );
  const items = recent.data?.rows ?? [];
  const markAll = useRepoMutation((r) => r.markNotificationsRead("all"), {
    invalidate: ["notifications"],
  });
  const markOne = useRepoMutation((r, id: string) => r.markNotificationsRead([id]), {
    invalidate: ["notifications"],
  });
  const count = unread.data?.total ?? 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label={count ? `Notifications, ${count} unread` : "Notifications"}
        >
          <Bell aria-hidden />
          {count > 0 && (
            <span className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] leading-4 font-semibold text-white">
              {count > 99 ? "99+" : count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-[22rem] flex-col overflow-hidden p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <p className="text-sm font-semibold">Notifications</p>
          <Button
            variant="ghost"
            size="xs"
            disabled={count === 0 || markAll.isPending}
            onClick={() => markAll.mutate(undefined)}
          >
            <CheckCheck aria-hidden /> Mark all read
          </Button>
        </div>
        <ul className="max-h-96 min-h-0 overflow-y-auto">
          {items.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {recent.error
                ? "Notifications could not be loaded."
                : recent.data
                  ? "No notifications."
                  : "Loading…"}
            </li>
          )}
          {items.map((n) => (
            <li key={n.id} className="border-b last:border-b-0">
              <Link
                href={n.linkPath ? href(n.linkPath) : href("/notifications")}
                onClick={() => {
                  if (!n.readAt) markOne.mutate(n.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex gap-2.5 px-3 py-2.5 text-sm hover:bg-muted/60",
                  !n.readAt && "bg-primary/[0.04]",
                )}
              >
                <span
                  aria-hidden
                  className="mt-1.5 size-2 shrink-0 rounded-full"
                  style={{ background: SEVERITY_DOT[n.severity] }}
                />
                <span className="min-w-0 flex-1">
                  <span className={cn("block wrap-anywhere", !n.readAt && "font-medium")}>
                    {n.title}
                  </span>
                  {n.body && (
                    <span className="block text-xs wrap-anywhere text-muted-foreground">
                      {n.body}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {relativeTime(n.createdAt)}
                    {!n.readAt && <span className="sr-only"> · unread</span>}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <div className="border-t p-1.5">
          <Button asChild variant="ghost" size="sm" className="w-full">
            <Link href={href("/notifications")} onClick={() => setOpen(false)}>
              View all notifications
            </Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
