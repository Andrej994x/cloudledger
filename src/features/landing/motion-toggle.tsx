"use client";

import { Pause, Play } from "lucide-react";
import { useState } from "react";

/** Stops every illustration of the public pages (WCAG 2.2.2): see `data-motion` in globals.css. */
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
      className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-white/10 hover:text-white motion-reduce:hidden pointer-coarse:h-11"
    >
      <Icon aria-hidden className="size-3.5" />
      {paused ? "Play animations" : "Pause animations"}
    </button>
  );
}
