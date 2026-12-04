import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("size-7", className)}>
      <rect width="32" height="32" rx="8" fill="var(--primary)" />
      <path
        d="M9.5 20.5a4.5 4.5 0 0 1 .9-8.9 6 6 0 0 1 11.4 1.3 3.8 3.8 0 0 1-.3 7.6Z"
        fill="none"
        stroke="var(--primary-foreground)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M12 17h8M12 20.5h8"
        stroke="var(--primary-foreground)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <LogoMark />
      <span className="text-[15px]">CloudLedger</span>
    </span>
  );
}
