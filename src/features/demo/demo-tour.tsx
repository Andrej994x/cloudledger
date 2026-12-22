"use client";

import { X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export const TOUR_STORAGE_KEY = "cloudledger.demo.tour.v1";

interface Step {
  target?: string;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  {
    title: "Welcome to CloudLedger",
    body: "You're exploring a fictional MSP, Atlas Cloud Partners, that manages three client companies on Azure. Every number is synthetic: Microsoft records are fixed synthetic examples, and costs and inventory run through the same code the product uses.",
  },
  {
    target: "client-switcher",
    title: "Switch client scope",
    body: "Look at the whole estate or focus on a single client. Every page follows this scope.",
  },
  {
    target: "kpis",
    title: "The estate at a glance",
    body: "Spend per currency (never mixed), Microsoft Secure Score, Azure Advisor, health and open actions.",
  },
  {
    target: "nav-inventory",
    title: "Unified inventory",
    body: "Every resource across tenants and subscriptions, with project, environment, tags and health.",
  },
  {
    target: "nav-map",
    title: "Infrastructure maps",
    body: "See how VMs, networks, databases and private endpoints connect, discovered from configuration.",
  },
  {
    target: "nav-costs",
    title: "FinOps",
    body: "Actual daily costs and budgets per client, project and environment.",
  },
  {
    target: "nav-security",
    title: "Microsoft security",
    body: "Defender for Cloud findings and Secure Score as Microsoft reports them, with your team's workflow beside them. Try acknowledging one.",
  },
  {
    target: "nav-actions",
    title: "Action Center",
    body: "Everything that needs attention, prioritized. When you're done, create a free account to connect your own Azure.",
  },
];

export function DemoTour({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [card, setCard] = useState({ width: 320, height: 220 });
  const cardRef = useRef<HTMLDivElement>(null);
  const step = STEPS[index]!;

  const finish = useCallback(() => {
    try {
      window.localStorage.setItem(TOUR_STORAGE_KEY, "done");
    } catch {
      // storage unavailable
    }
    setIndex(0);
    onClose();
  }, [onClose]);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const el = step.target
        ? (Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${step.target}"]`)).find(
            (e) => e.offsetParent !== null,
          ) ?? null)
        : null;
      if (el) el.scrollIntoView({ block: "nearest" });
      setRect(el ? el.getBoundingClientRect() : null);
      const box = cardRef.current;
      if (box) setCard({ width: box.offsetWidth, height: box.offsetHeight });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, step.target]);

  useEffect(() => {
    if (!open) return;
    cardRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
      if (e.key === "ArrowRight") setIndex((i) => Math.min(i + 1, STEPS.length - 1));
      if (e.key === "ArrowLeft") setIndex((i) => Math.max(i - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, finish, index]);

  if (!open) return null;

  let style: React.CSSProperties = {
    left: "50%",
    top: "50%",
    transform: "translate(-50%, -50%)",
  };
  if (rect && typeof window !== "undefined") {
    const beside = window.innerWidth - rect.right > card.width + 24 && rect.width < 300;
    const below = rect.bottom + 12 + card.height < window.innerHeight;
    // The whole card stays on the screen, whatever its text length and the screen height.
    const keep = (value: number, size: number, screen: number) =>
      Math.max(12, Math.min(value, screen - size - 12));
    style = {
      left: keep(beside ? rect.right + 12 : rect.left, card.width, window.innerWidth),
      top: keep(
        beside ? rect.top - 8 : below ? rect.bottom + 12 : rect.top - 12 - card.height,
        card.height,
        window.innerHeight,
      ),
    };
  }

  return (
    <div className="fixed inset-0 z-[70]" aria-live="polite">
      <div className="absolute inset-0 bg-slate-950/30" onClick={finish} aria-hidden />
      {rect && (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-md ring-2 ring-primary ring-offset-2 ring-offset-background transition-all"
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        tabIndex={-1}
        className="absolute max-h-[calc(100dvh-24px)] w-[min(320px,calc(100vw-24px))] overflow-y-auto rounded-lg border bg-popover p-4 text-popover-foreground shadow-xl outline-none"
        style={style}
      >
        <div className="mb-1 flex items-start justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Step {index + 1} of {STEPS.length}
          </p>
          <Button
            variant="ghost"
            size="icon-sm"
            className="-mt-1 -mr-1"
            onClick={finish}
            aria-label="Skip tour"
          >
            <X aria-hidden />
          </Button>
        </div>
        <h2 id="tour-title" className="font-semibold">
          {step.title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={finish}>
            Skip tour
          </Button>
          <div className="flex gap-2">
            {index > 0 && (
              <Button variant="outline" size="sm" onClick={() => setIndex(index - 1)}>
                Back
              </Button>
            )}
            {index < STEPS.length - 1 ? (
              <Button size="sm" onClick={() => setIndex(index + 1)}>
                Next
              </Button>
            ) : (
              <Button size="sm" onClick={finish}>
                Finish
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
