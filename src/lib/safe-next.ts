/**
 * Post-authentication destinations must be same-site relative paths. Anything else
 * (absolute URLs, protocol-relative `//host`, backslash tricks) falls back, which prevents
 * open redirects through `?next=`.
 */
export function safeNext(value: string | null | undefined, fallback = "/app"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || /[\\\s]/.test(value))
    return fallback;
  return value;
}
