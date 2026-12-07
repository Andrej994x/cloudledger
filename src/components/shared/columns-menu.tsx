"use client";

import { Columns3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Column visibility for a data table (spec §16 "column selection", data tables "column
 * visibility"). Columns that identify a row cannot be hidden.
 */
export function ColumnsMenu<Id extends string>({
  columns,
  hidden,
  onChange,
}: {
  columns: readonly { id: Id; label: string; hideable: boolean }[];
  hidden: readonly Id[];
  onChange: (hidden: Id[]) => void;
}) {
  const shown = columns.length - hidden.length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Columns, ${shown} of ${columns.length} shown`}
        >
          <Columns3 aria-hidden /> Columns
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>Show columns</DropdownMenuLabel>
        {columns.map((c) => (
          <DropdownMenuCheckboxItem
            key={c.id}
            checked={!hidden.includes(c.id)}
            disabled={!c.hideable}
            // Keep the menu open while choosing several columns.
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(checked) =>
              onChange(checked ? hidden.filter((h) => h !== c.id) : [...hidden, c.id])
            }
          >
            {c.label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={hidden.length === 0} onSelect={() => onChange([])}>
          Show all columns
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
