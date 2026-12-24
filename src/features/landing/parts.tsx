import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Container({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("mx-auto w-full max-w-7xl px-5 sm:px-8 2xl:max-w-[86rem]", className)}
      {...props}
    />
  );
}

/**
 * A page section. `dark` is the brand surface of the sidebar and the sign-in page in both
 * themes: everything inside uses the dark tokens, `--stage` is the surface itself.
 */
export function Section({
  id,
  titleId,
  tone = "plain",
  className,
  children,
}: {
  id?: string;
  titleId: string;
  tone?: "plain" | "raised" | "dark";
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      // The mobile menu moves the focus here after it closes.
      tabIndex={id ? -1 : undefined}
      className={cn(
        "relative focus-visible:outline-none",
        tone === "raised" && "border-y bg-surface",
        tone === "dark" &&
          "isolate overflow-hidden border-y border-sidebar-border bg-sidebar [--stage:var(--sidebar)]",
      )}
    >
      {tone === "dark" && <LedgerPaper />}
      <div className={cn(tone === "dark" && "dark text-foreground")}>
        <Container className={cn("py-16 sm:py-24 lg:py-28", className)}>{children}</Container>
      </div>
    </section>
  );
}

/**
 * Fine horizontal rules, like the pages of an account book, behind the dark sections. The glow
 * ends below the upper edge, so the header and the hero are one surface.
 */
function LedgerPaper() {
  return (
    <div
      aria-hidden
      className="absolute inset-0 -z-10 bg-[radial-gradient(var(--glow),color-mix(in_oklab,var(--primary)_34%,transparent),transparent_72%),repeating-linear-gradient(to_bottom,transparent_0_47px,rgb(255_255_255/0.045)_47px_48px)] [--glow:120%_38%_at_60%_62%] lg:[--glow:50%_48%_at_78%_52%]"
    />
  );
}

export function SectionHeading({
  id,
  title,
  children,
  as: Heading = "h2",
  centered = false,
}: {
  id: string;
  title: string;
  children?: ReactNode;
  as?: "h1" | "h2";
  /** Title in the middle with the text under it, on large screens. */
  centered?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid gap-x-12 gap-y-5",
        centered
          ? "lg:justify-items-center lg:text-center"
          : "items-end lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]",
      )}
    >
      <Heading
        id={id}
        className={cn(
          "max-w-[18ch] text-[clamp(1.875rem,1.35rem+2.1vw,3.125rem)] leading-[1.08] font-semibold tracking-[-0.025em] text-balance [overflow-wrap:break-word]",
          centered && "lg:max-w-[24ch]",
        )}
      >
        {title}
      </Heading>
      {children && (
        <p
          className={cn(
            "max-w-2xl text-base leading-relaxed text-pretty text-muted-foreground sm:text-lg",
            centered && "lg:text-balance",
          )}
        >
          {children}
        </p>
      )}
    </div>
  );
}

/** Marks every illustration that shows names or numbers (PC-14). */
export function SyntheticTag({ className }: { className?: string }) {
  return (
    <span className={cn("shrink-0 text-xs text-muted-foreground", className)}>Synthetic data</span>
  );
}

/** Sections of the home page are plain anchors (native scrolling); pages use the router. */
export function SiteLink({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  return href.startsWith("/#") ? <a href={href} {...props} /> : <Link href={href} {...props} />;
}

/**
 * A line with glowing points travelling along it (drawn from the source to the target). The
 * dash pattern repeats every 40 px, the distance one cycle of `auth-flow` moves.
 */
export function FlowLine({ d, color, delay = 0 }: { d: string; color: string; delay?: number }) {
  const line = { d, stroke: color, vectorEffect: "non-scaling-stroke" as const };
  const moving = {
    ...line,
    strokeDasharray: "0.1 39.9",
    className: "motion-safe:animate-auth-flow",
    style: { animationDelay: `${delay}s` },
  };
  return (
    <g fill="none" strokeLinecap="round">
      <path {...line} strokeOpacity="0.4" strokeWidth="1.5" />
      <path {...moving} strokeOpacity="0.28" strokeWidth="11" />
      <path {...moving} strokeWidth="4.5" />
    </g>
  );
}
