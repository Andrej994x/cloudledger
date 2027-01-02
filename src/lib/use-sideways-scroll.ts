"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Tracks a box that scrolls sideways: whether content is hidden before (`start`) or after
 * (`end`) the visible part. Wide tables and tab lists use it to show that there is more, and
 * to become reachable with the keyboard only while there is something to scroll.
 */
export function useSidewaysScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 1;
      // A box that only clips does not count what it clips in every browser; its content does.
      const width = Math.max(el.scrollWidth, el.firstElementChild?.scrollWidth ?? 0);
      const end = width - el.clientWidth - el.scrollLeft > 1;
      setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    if (typeof ResizeObserver === "undefined")
      return () => el.removeEventListener("scroll", update);
    // The box changes with the window; its content changes with the data and visible columns.
    const observer = new ResizeObserver(update);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  return { ref, ...edges, scrollable: edges.start || edges.end };
}
