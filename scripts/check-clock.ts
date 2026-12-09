/**
 * Clock preflight for two-step verification (TOTP).
 *
 *   pnpm check:clock
 *
 * Compares this computer's clock and the local Supabase stack's clock (the `Date` header of
 * its API gateway, which runs in the same Docker VM as Supabase Auth) with internet time from
 * a few well-known HTTPS servers. Sends only HEAD requests; nothing about the user or project
 * leaves the machine. Exits 1 when a clock is off by more than 10 seconds: authenticator apps
 * use network time, and Supabase Auth accepts codes only within ±30 s of its own clock.
 */
import {
  assessClock,
  offsetSeconds,
  parseHttpDate,
  type ClockAssessment,
} from "@/lib/clock/offset";

const REFERENCES = [
  "https://www.cloudflare.com",
  "https://www.microsoft.com",
  "https://www.google.com",
];

/** Reads a server's `Date` header; returns that server's time and our local request times. */
async function serverTime(url: string) {
  const sentAt = Date.now();
  const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8000) });
  const receivedAt = Date.now();
  const seconds = parseHttpDate(res.headers.get("date"));
  return seconds === null ? null : { sentAt, receivedAt, seconds };
}

async function main() {
  const references = (
    await Promise.all(REFERENCES.map((u) => serverTime(u).catch(() => null)))
  ).filter((r) => r !== null);
  const hostOffsets = references.map((r) => offsetSeconds(r.sentAt, r.receivedAt, r.seconds));
  const results: ClockAssessment[] = [assessClock("This computer", hostOffsets)];

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    const local = await serverTime(`${supabaseUrl}/auth/v1/health`).catch(() => null);
    if (!local) {
      results.push({
        status: "unknown",
        message: `Local Supabase (${supabaseUrl}) did not answer.`,
      });
    } else {
      // Local Supabase's offset from internet time = its offset from this computer plus
      // this computer's offset from internet time.
      const stackVsHost = -offsetSeconds(local.sentAt, local.receivedAt, local.seconds);
      results.push(
        assessClock(
          "Local Supabase (Docker)",
          hostOffsets.map((h) => h + stackVsHost),
        ),
      );
    }
  }

  for (const r of results) {
    console.log(
      `${r.status === "ok" ? "ok  " : r.status === "drift" ? "FAIL" : "WARN"}  ${r.message}`,
    );
  }
  if (results.some((r) => r.status === "drift")) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
