"use client";

import { Globe2 } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClientName, useClients } from "@/lib/data/hooks";

const ALL = "__all__";

/** The one name for "every client of the organization" in forms and lists. */
export const WHOLE_ORGANIZATION = "Whole organization";

/** Undefined until the person chose, null for the whole organization, otherwise one client. */
export type ClientScope = string | null | undefined;

/**
 * Chooses where something applies. Nothing is preselected on the person's behalf: a form passes
 * the client of the page header, and with "All clients" there it stays open until somebody chooses,
 * so a record never reaches the whole organization unnoticed.
 */
export function ClientScopeSelect({
  id,
  value,
  onChange,
  whole,
  locked = false,
  invalid = false,
  describedBy,
}: {
  id: string;
  value: ClientScope;
  onChange: (value: string | null) => void;
  /** Offer the whole organization; only members with access to every client may use it. */
  whole: boolean;
  locked?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { data: clients = [] } = useClients();
  const clientName = useClientName();
  // A stored client that is archived is not in the list, and its name is still shown.
  const missing = value && !clients.some((c) => c.id === value) ? value : null;
  return (
    <Select
      value={value === undefined ? "" : (value ?? ALL)}
      onValueChange={(v) => onChange(v === ALL ? null : v)}
      disabled={locked}
    >
      <SelectTrigger
        id={id}
        className="w-full"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      >
        <SelectValue placeholder={whole ? "Choose a client or all clients" : "Select a client"} />
      </SelectTrigger>
      <SelectContent>
        {(whole || value === null) && (
          <SelectItem value={ALL}>{WHOLE_ORGANIZATION} (all clients)</SelectItem>
        )}
        {missing && <SelectItem value={missing}>{clientName(missing)}</SelectItem>}
        {clients.map((c) => (
          <SelectItem key={c.id} value={c.id}>
            {c.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Said wherever something is about to apply to every client. */
export function WholeOrganizationNote({
  what,
}: {
  what: "This rule applies to" | "This budget covers";
}) {
  return (
    <span className="flex items-start gap-1.5 text-warning">
      <Globe2 aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{what} every client, including clients added later.</span>
    </span>
  );
}
