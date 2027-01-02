"use client";

import { Check, ChevronDown, Download, Search, SlidersHorizontal, X } from "lucide-react";
import { Children, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { csvFilename, toCsv, type CsvColumn } from "@/lib/domain/csv";
import { formatNumber } from "@/lib/domain/format";
import { cn } from "@/lib/utils";

/** More controls than this fill the first screen of a phone before the first result. */
const PHONE_CONTROLS = 6;

/**
 * The search and filter row of a list. On a phone, many filters stand behind one "Filters"
 * button; the search, the export and every filter in use (`data-keep`) always stay in view.
 */
export function FilterBar({ children, className }: { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const many = Children.toArray(children).length > PHONE_CONTROLS;
  return (
    <div
      role="group"
      aria-label="Filters"
      className={cn(
        "mb-3 flex flex-wrap items-center gap-2",
        many &&
          !open &&
          "max-sm:[&>*:not([data-keep]):not(:has([data-keep])):not([data-filters-toggle])]:hidden",
        className,
      )}
    >
      {children}
      {many && (
        <Button
          variant="outline"
          size="sm"
          data-filters-toggle
          className="sm:hidden"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <SlidersHorizontal aria-hidden /> {open ? "Fewer filters" : "All filters"}
        </Button>
      )}
    </div>
  );
}

/** Text search with a short debounce. */
export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  className,
  label = "Search",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  label?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync external resets
    setDraft(value);
  }, [value]);
  useEffect(() => {
    if (draft === value) return;
    const t = window.setTimeout(() => onChange(draft), 250);
    return () => window.clearTimeout(t);
  }, [draft, value, onChange]);
  return (
    <div data-keep className={cn("relative w-full sm:w-64", className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={placeholder}
        className="h-8 pl-8 pointer-coarse:h-10"
        maxLength={100}
      />
    </div>
  );
}

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
  icon?: ReactNode;
}

export function MultiFilter({
  label,
  options,
  selected,
  onChange,
  searchable,
}: {
  label: string;
  options: FilterOption[];
  selected: readonly string[];
  onChange: (values: string[]) => void;
  searchable?: boolean;
}) {
  const toggle = (v: string) =>
    onChange(selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          data-keep={selected.length ? "" : undefined}
          className={cn(selected.length && "border-primary/50")}
        >
          {label}
          {selected.length > 0 && (
            <Badge variant="default" className="px-1 py-0">
              {selected.length}
            </Badge>
          )}
          <ChevronDown aria-hidden className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          {searchable && <CommandInput placeholder={`Filter ${label.toLowerCase()}…`} />}
          <CommandList>
            <CommandEmpty>No options.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => {
                const on = selected.includes(o.value);
                return (
                  <CommandItem
                    key={o.value}
                    value={`${o.label} ${o.value}`}
                    onSelect={() => toggle(o.value)}
                    aria-checked={on}
                    role="menuitemcheckbox"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded-sm border",
                        on ? "border-primary bg-primary text-primary-foreground" : "border-input",
                      )}
                    >
                      {on && <Check className="size-3" />}
                    </span>
                    {o.icon}
                    <span className="min-w-0 wrap-anywhere">{o.label}</span>
                    {o.count != null && (
                      <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                        {formatNumber(o.count)}
                      </span>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
          {selected.length > 0 && (
            <div className="border-t p-1">
              <Button variant="ghost" size="xs" className="w-full" onClick={() => onChange([])}>
                Clear
              </Button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function ClearFilters({ onClear, active }: { onClear: () => void; active: boolean }) {
  if (!active) return null;
  return (
    <Button variant="ghost" size="sm" data-keep onClick={onClear}>
      <X aria-hidden /> Clear filters
    </Button>
  );
}

export function downloadText(filename: string, content: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function isCsvExport<T>(v: readonly T[] | CsvExport<T>): v is CsvExport<T> {
  return !Array.isArray(v);
}

/** Rows to export; `partial` explains why they are not every matching row (F-402). */
export interface CsvExport<T> {
  rows: readonly T[];
  partial?: string | null;
}

/**
 * Exports rows as CSV (formula-injection safe). `load` may fetch all pages first. A partial
 * export is named `…-partial-….csv` and announced, never presented as complete.
 */
export function ExportCsvButton<T>({
  name,
  columns,
  load,
  disabled,
}: {
  name: string;
  columns: CsvColumn<T>[];
  load: () => Promise<readonly T[] | CsvExport<T>> | readonly T[] | CsvExport<T>;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      data-keep
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          const loaded = await load();
          const { rows, partial } = isCsvExport(loaded) ? loaded : { rows: loaded, partial: null };
          downloadText(csvFilename(partial ? `${name}-partial` : name), toCsv(rows, columns));
          if (partial) toast.warning("Partial export", { description: partial, duration: 15_000 });
        } catch (e) {
          toast.error("Export failed, no file was saved", {
            description: e instanceof Error ? e.message : undefined,
          });
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download aria-hidden /> {busy ? "Exporting…" : "Export CSV"}
    </Button>
  );
}
