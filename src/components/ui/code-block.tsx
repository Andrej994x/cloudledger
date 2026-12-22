import { cn } from "@/lib/utils";

/** Preformatted text that scrolls in its own box, with touch, a mouse or the arrow keys. */
export function CodeBlock({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <pre
      tabIndex={0}
      role="group"
      aria-label={label}
      className={cn(
        "overflow-auto rounded-md bg-muted font-mono text-xs focus-visible:outline-2 focus-visible:outline-ring print:max-h-none print:whitespace-pre-wrap",
        className,
      )}
    >
      {children}
    </pre>
  );
}
