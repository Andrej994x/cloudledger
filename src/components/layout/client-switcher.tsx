"use client";

import { Check, ChevronsUpDown, Globe2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useClients } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { cn } from "@/lib/utils";

export function ClientSwitcher({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const { clientId, setClientId } = useScope();
  const { data: clients = [] } = useClients();
  const current = clients.find((c) => c.id === clientId) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label="Select client scope"
          data-tour="client-switcher"
          className={cn("max-w-[15rem] justify-between gap-2", className)}
        >
          {current ? (
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ background: current.color }}
              />
              <span className="truncate" title={current.name}>
                {current.name}
              </span>
            </span>
          ) : (
            <span className="flex min-w-0 items-center gap-2">
              <Globe2 aria-hidden className="text-muted-foreground" />
              <span className="truncate">All clients</span>
            </span>
          )}
          <ChevronsUpDown aria-hidden className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Find a client…" />
          <CommandList>
            <CommandEmpty>No client found.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__all__ all clients organization"
                onSelect={() => {
                  setClientId(null);
                  setOpen(false);
                }}
              >
                <Globe2 aria-hidden />
                All clients
                {!current && <Check aria-hidden className="ml-auto" />}
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading="Clients">
              {clients.map((c) => (
                <CommandItem
                  key={c.id}
                  value={`${c.name} ${c.id}`}
                  onSelect={() => {
                    setClientId(c.id);
                    setOpen(false);
                  }}
                >
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: c.color }}
                  />
                  <span className="min-w-0 wrap-anywhere">{c.name}</span>
                  {current?.id === c.id && <Check aria-hidden className="ml-auto" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
