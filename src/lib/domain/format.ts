const currencyFormatters = new Map<string, Intl.NumberFormat>();

/** Formats an amount in its own currency. Never converts. */
export function formatCurrency(
  amount: number,
  currency: string,
  opts: { compact?: boolean; decimals?: number } = {},
): string {
  const large = Math.abs(amount) >= 1000;
  const min = opts.decimals ?? (large ? 0 : 2);
  const max = opts.decimals ?? (!large ? 2 : opts.compact ? 1 : 0);
  // The decimals belong to the amount, so they are part of the key (C71-B7): otherwise the first
  // amount formatted decided them for every later one, and €0.42 could read "€0".
  const key = `${currency}:${opts.compact ? "c" : "f"}:${min}:${max}`;
  let f = currencyFormatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      notation: opts.compact ? "compact" : "standard",
      minimumFractionDigits: min,
      maximumFractionDigits: max,
    });
    currencyFormatters.set(key, f);
  }
  // A real amount below half a cent is small, not zero.
  const least = 10 ** -max;
  if (amount !== 0 && Math.abs(amount) < least / 2)
    return amount < 0 ? `>${f.format(-least)}` : `<${f.format(least)}`;
  return f.format(amount);
}

export function formatNumber(n: number, opts: Intl.NumberFormatOptions = {}): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, ...opts }).format(n);
}

export function formatCompact(n: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(
    n,
  );
}

export function formatPercent(ratio: number, digits = 0): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatSignedPercent(ratio: number, digits = 1): string {
  const v = ratio * 100;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}%`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(iso: string | null | undefined, opts: { time?: boolean } = {}): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(opts.time ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
    timeZone: "UTC",
  }).format(d);
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  }).format(d);
}

export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "never";
  const seconds = Math.round((now.getTime() - new Date(iso).getTime()) / 1000);
  const abs = Math.abs(seconds);
  const suffix = seconds >= 0 ? "ago" : "from now";
  if (abs < 60) return seconds >= 0 ? "just now" : "in a moment";
  const units: [number, string][] = [
    [60, "minute"],
    [3600, "hour"],
    [86400, "day"],
    [2592000, "month"],
    [31536000, "year"],
  ];
  let unit = "minute";
  let value = abs / 60;
  for (let i = units.length - 1; i >= 0; i--) {
    const [size, name] = units[i]!;
    if (abs >= size) {
      unit = name;
      value = abs / size;
      break;
    }
  }
  const n = Math.floor(value);
  return `${n} ${unit}${n === 1 ? "" : "s"} ${suffix}`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export function titleCase(s: string): string {
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function pluralize(n: number, singular: string, plural = `${singular}s`): string {
  return `${formatNumber(n, { maximumFractionDigits: 0 })} ${n === 1 ? singular : plural}`;
}
