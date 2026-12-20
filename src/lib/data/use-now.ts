"use client";

import { useEffect, useState } from "react";

/**
 * The current time, re-read every `intervalMs` (default one minute). Time-based states such as
 * capability freshness (C1-13) then advance on a page that stays open with unchanged data, as
 * they must when no synchronization runs (CX-R1-06).
 */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
