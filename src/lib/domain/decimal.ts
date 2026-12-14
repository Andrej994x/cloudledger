/**
 * Exact decimal text (CBD-28a). Azure Advisor savings estimates are kept as the decimal text
 * Microsoft returned and never pass through a JavaScript number, so no digit is lost. These
 * helpers validate, compare and display such text without converting it.
 */

const DECIMAL = /^[+]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** Limits far inside PostgreSQL `numeric` (131072 digits before and 16383 after the point). */
const MAX_DIGITS = 1000;
const MAX_EXPONENT = 1000;

export type DecimalCheck = { ok: true; text: string } | { ok: false; reason: string };

/**
 * Whether the text is a positive decimal number CloudLedger can store exactly. The significand
 * must contain a non-zero digit (N12): "0e5" and "0.000" are zero, not positive.
 */
export function checkPositiveDecimal(raw: string): DecimalCheck {
  const text = raw.trim();
  if (/^-/.test(text) && DECIMAL.test(text.slice(1))) {
    return { ok: false, reason: "not a positive amount" };
  }
  const m = DECIMAL.exec(text);
  if (!m) return { ok: false, reason: "not a decimal number" };
  const significand = m[1]!;
  const digits = significand.replace(".", "").length;
  const exponent = m[3] ? Number(m[3].slice(1)) : 0;
  if (digits > MAX_DIGITS || !Number.isFinite(exponent) || Math.abs(exponent) > MAX_EXPONENT) {
    return { ok: false, reason: "exceeds the supported size" };
  }
  if (!/[1-9]/.test(significand)) return { ok: false, reason: "not a positive amount" };
  return { ok: true, text };
}

/** Digits without leading or trailing zeros, and the power of ten of the last digit. */
function parts(text: string): { digits: string; exp: number } {
  const m = DECIMAL.exec(text.trim());
  if (!m) throw new Error("Not a decimal number");
  const [int, frac = ""] = m[1]!.split(".");
  let digits = `${int}${frac}`;
  let exp = (m[3] ? Number(m[3].slice(1)) : 0) - frac.length;
  digits = digits.replace(/^0+/, "");
  const trailing = digits.length - digits.replace(/0+$/, "").length;
  digits = digits.slice(0, digits.length - trailing);
  exp += trailing;
  return { digits, exp };
}

/** Compares two non-negative decimal texts exactly: negative, zero or positive. */
export function compareDecimal(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  if (!x.digits || !y.digits) return (x.digits ? 1 : 0) - (y.digits ? 1 : 0);
  // Magnitude: position of the most significant digit.
  const mx = x.digits.length + x.exp;
  const my = y.digits.length + y.exp;
  if (mx !== my) return mx - my;
  const len = Math.max(x.digits.length, y.digits.length);
  const dx = x.digits.padEnd(len, "0");
  const dy = y.digits.padEnd(len, "0");
  return dx < dy ? -1 : dx > dy ? 1 : 0;
}

/** Plain decimal notation of a decimal text (no exponent), exactly. */
export function plainDecimal(text: string): string {
  const { digits, exp } = parts(text);
  if (!digits) return "0";
  if (exp >= 0) return digits + "0".repeat(exp);
  const point = digits.length + exp;
  return point > 0
    ? `${digits.slice(0, point)}.${digits.slice(point)}`
    : `0.${"0".repeat(-point)}${digits}`;
}

const formatters = new Map<string, Intl.NumberFormat>();

/**
 * A positive decimal text as a currency amount rounded half-up to 2 decimals, for display only
 * (the exact value is shown beside it). A value below 0.01 is shown as "< 0.01", never as 0.
 * Intl formats the decimal string exactly; it is never converted to a number.
 */
export function formatExactCurrency(text: string, currency: string): string {
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      roundingMode: "halfExpand",
    });
    formatters.set(currency, f);
  }
  const plain = plainDecimal(text);
  type Formattable = Parameters<Intl.NumberFormat["format"]>[0];
  if (compareDecimal(plain, "0.01") < 0) return `< ${f.format("0.01" as Formattable)}`;
  return f.format(plain as Formattable);
}
