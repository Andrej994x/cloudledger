/** UTC date helpers. All CloudLedger dates are ISO-8601 strings in UTC. */

export const DAY_MS = 86_400_000;

export function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function parseISODate(s: string): Date {
  return new Date(`${s.slice(0, 10)}T00:00:00.000Z`);
}

export function addDays(isoDate: string, days: number): string {
  return toISODate(new Date(parseISODate(isoDate).getTime() + days * DAY_MS));
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseISODate(a).getTime() - parseISODate(b).getTime()) / DAY_MS);
}

export function startOfMonth(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`;
}

export function daysInMonth(isoDate: string): number {
  const d = parseISODate(isoDate);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
}

export function endOfMonth(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-${String(daysInMonth(isoDate)).padStart(2, "0")}`;
}

export function addMonths(isoDate: string, months: number): string {
  const d = parseISODate(startOfMonth(isoDate));
  return toISODate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1)));
}

export function todayISO(now: Date = new Date()): string {
  return toISODate(now);
}

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export interface DateRange {
  from: string;
  to: string;
}

export type RangePreset = "7d" | "30d" | "90d" | "mtd" | "last_month";

export function rangeFromPreset(preset: RangePreset, today: string = todayISO()): DateRange {
  switch (preset) {
    case "7d":
      return { from: addDays(today, -6), to: today };
    case "30d":
      return { from: addDays(today, -29), to: today };
    case "90d":
      return { from: addDays(today, -89), to: today };
    case "mtd":
      return { from: startOfMonth(today), to: today };
    case "last_month": {
      const start = addMonths(today, -1);
      return { from: start, to: endOfMonth(start) };
    }
  }
}

export const RANGE_PRESET_LABELS: Record<RangePreset, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  mtd: "Month to date",
  last_month: "Last month",
};
