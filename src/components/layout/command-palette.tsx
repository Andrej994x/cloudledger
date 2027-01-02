"use client";

import { AppWindow, Building2, Search, Server } from "lucide-react";
import { useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useClients, useRepoQuery, useDirectoryTitle } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { objectHref } from "@/lib/domain/directory-findings";
import { typeLabel } from "@/lib/domain/resource-types";
import { ALL_NAV_ITEMS } from "./nav-config";

export function CommandPalette() {
  const title = useDirectoryTitle();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const deferred = useDeferredValue(search.trim());
  const router = useRouter();
  const href = useHref();
  const can = useCan();
  const { setClientId } = useScope();
  const { data: clients = [] } = useClients();
  const { data: resources } = useRepoQuery(
    ["resources", "palette", deferred],
    (r) => r.listResources({ search: deferred, pageSize: 8 }),
    { enabled: open && deferred.length >= 2 },
  );

  // App registrations and enterprise applications, by name or id; the database applies the same
  // permission and client access. People are searched only in Identity.
  const identity = can("identity.view");
  const { data: applications } = useRepoQuery(
    ["directory", "palette", deferred],
    (r) => r.searchApplications(deferred, 8),
    { enabled: open && identity && deferred.length >= 2 },
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (path: string) => {
    setOpen(false);
    setSearch("");
    router.push(href(path));
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        className="size-8 justify-center gap-2 px-0 text-muted-foreground xl:w-full xl:max-w-xs xl:justify-start xl:px-3 pointer-coarse:w-10 pointer-coarse:xl:w-full"
        aria-keyshortcuts="Control+K"
      >
        <Search aria-hidden />
        {/* The accessible name always contains the visible label (F-16). */}
        <span className="sr-only xl:hidden">Search</span>
        <span className="hidden truncate xl:inline">Search resources, pages…</span>
        <kbd className="ml-auto hidden rounded border bg-muted px-1.5 font-mono text-[10px] xl:inline">
          Ctrl K
        </kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* At the top on a phone, where the on-screen keyboard covers the lower half. */}
        <DialogContent
          className="top-3 translate-y-0 overflow-hidden p-0 sm:top-1/2 sm:max-w-lg sm:-translate-y-1/2 sm:p-0 short:top-3 short:translate-y-0"
          aria-describedby={undefined}
        >
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">
            Jump to a page, switch client or find a resource or application.
          </DialogDescription>
          <Command shouldFilter={true}>
            <CommandInput
              placeholder={
                identity
                  ? "Search resources, applications, pages…"
                  : "Search resources, pages, clients…"
              }
              value={search}
              onValueChange={setSearch}
            />
            <CommandList className="max-h-[min(24rem,calc(100dvh-6rem))]">
              <CommandEmpty>No results.</CommandEmpty>
              {resources && resources.rows.length > 0 && (
                <CommandGroup heading="Resources">
                  {resources.rows.map((r) => (
                    <CommandItem
                      key={r.id}
                      value={`${r.name} ${r.providerType} ${r.resourceGroup ?? ""} ${deferred}`}
                      onSelect={() => go(`/inventory/${r.id}`)}
                    >
                      <Server aria-hidden />
                      <span className="min-w-0 wrap-anywhere">{r.name}</span>
                      <span className="ml-auto text-right text-xs text-muted-foreground">
                        {typeLabel(r.providerType)}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {identity && !!applications?.length && (
                <CommandGroup heading="Applications in Microsoft Entra ID">
                  {applications.map((a) => (
                    <CommandItem
                      key={a.id}
                      value={`${a.displayName ?? ""} ${a.appId ?? ""} ${a.objectId} ${a.type} ${deferred}`}
                      onSelect={() => go(objectHref(a))}
                    >
                      <AppWindow aria-hidden />
                      <span className="min-w-0 wrap-anywhere">
                        {a.displayName ?? "Name not returned"}
                      </span>
                      <span className="ml-auto text-right text-xs text-muted-foreground">
                        {a.type === "application" ? "App registration" : "Enterprise application"}
                        <span className="block">{title(a.connectionId)}</span>
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              <CommandGroup heading="Pages">
                {ALL_NAV_ITEMS.filter((i) => !i.permission || can(i.permission)).map((i) => {
                  const Icon = i.icon;
                  return (
                    <CommandItem key={i.path} value={`page ${i.label}`} onSelect={() => go(i.path)}>
                      <Icon aria-hidden />
                      {i.label}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
              <CommandGroup heading="Switch client">
                {clients.map((c) => (
                  <CommandItem
                    key={c.id}
                    value={`client ${c.name}`}
                    onSelect={() => {
                      setClientId(c.id);
                      setOpen(false);
                    }}
                  >
                    <Building2 aria-hidden />
                    {c.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
