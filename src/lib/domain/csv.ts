/**
 * CSV export with spreadsheet formula-injection protection (CWE-1236, OWASP "CSV Injection").
 * Any text cell that a spreadsheet could interpret as a formula is prefixed with a single
 * quote. That covers:
 * - a leading tab, carriage return or line feed (F-241);
 * - the formula triggers = + - @ and their full-width and small-form variants
 *   (U+FF1D U+FF0B U+FF0D U+FF20, U+FE66 U+FE62 U+FE63 U+FE6B), which some locales and input
 *   methods accept as formula input (F-241) — as the first character or after leading
 *   whitespace, because some applications trim it on import.
 * Numbers are written as numbers (a negative amount is a value, not a formula).
 */
const FORMULA_TRIGGERS = "=+\\-@\uFF1D\uFF0B\uFF0D\uFF20\uFE66\uFE62\uFE63\uFE6B";
const LEADING_SPACE = "\\s\u00A0\u3000";
const FORMULA_PREFIX = new RegExp(`^(?:[\\t\\r\\n]|[${LEADING_SPACE}]*[${FORMULA_TRIGGERS}])`, "u");

export function sanitizeCsvCell(value: unknown): string {
  if (value == null) return "";
  let s: string;
  if (typeof value === "number") {
    // Negative numbers are legitimate numeric values, not formulas.
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") s = value ? "true" : "false";
  else if (value instanceof Date) s = value.toISOString();
  else if (typeof value === "object") s = JSON.stringify(value);
  else s = String(value);
  if (FORMULA_PREFIX.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

export function toCsv<T>(rows: readonly T[], columns: readonly CsvColumn<T>[]): string {
  const header = columns.map((c) => sanitizeCsvCell(c.header)).join(",");
  const body = rows.map((r) => columns.map((c) => sanitizeCsvCell(c.value(r))).join(","));
  // UTF-8 BOM so spreadsheet applications detect the encoding.
  return `﻿${[header, ...body].join("\r\n")}\r\n`;
}

export function csvFilename(
  base: string,
  date: string = new Date().toISOString().slice(0, 10),
): string {
  const safe = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `cloudledger-${safe || "export"}-${date}.csv`;
}
