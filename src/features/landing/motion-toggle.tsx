"use client";

import { Pause, Play } from "lucide-react";
import { useState } from "react";

/**
 * Stops every illustration of the page (WCAG 2.2.2): see `data-motion` in globals.css. Like the
 * skip link it appears only while it has the keyboard focus; the system setting "reduce motion"
 * works without it.
 */
export function MotionToggle() {
  const [paused, setPaused] = useState(false);
  const Icon = paused ? Play : Pause;
  return (
    <button
      type="button"
      onClick={() => {
        document.documentElement.dataset.motion = paused ? "running" : "paused";
        setPaused(!paused);
      }}
      className="sr-only rounded-md bg-white text-sm font-medium text-[#0f1729] focus-visible:not-sr-only focus-visible:absolute focus-visible:top-3 focus-visible:right-0 focus-visible:flex focus-visible:h-9 focus-visible:items-center focus-visible:gap-1.5 focus-visible:px-3 motion-reduce:hidden"
    >
      <Icon aria-hidden className="size-3.5" />
      {paused ? "Play animations" : "Pause animations"}
    </button>
  );
}
