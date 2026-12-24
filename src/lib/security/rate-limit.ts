/**
 * Request limits in the memory of this server process: no database and nothing stored. Each
 * instance counts for itself and starts at zero after a restart, so this slows abuse down but is
 * not a hard limit across several instances (docs/EMAIL.md#contact-form).
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    /** A flood of different keys cannot fill the memory. */
    private readonly maxKeys = 10_000,
  ) {}

  /** Counts one request. False when the key has used up its requests of the window. */
  take(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.limit) return false;
    recent.push(now);
    // Written again, so the oldest key is always the first one of the map.
    this.hits.delete(key);
    if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
    this.hits.set(key, recent);
    return true;
  }
}

/**
 * Who sent the request, for counting only. The last `x-forwarded-for` entry is the one written by
 * the proxy in front of the app; earlier entries can be typed by the sender. One IPv6 customer
 * usually holds a whole /64, so those count together.
 */
export function visitorKey(headers: Headers): string {
  const ip = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().toLowerCase();
  if (!ip) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(":")) return ip.slice(0, 64);
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill("0"), ...right]
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, "").slice(0, 4))
    .join(":");
}
