"use client";

import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Compact segmented control (pill style) for choosing one view option, such as a date range
 * or a currency. It is a radio group, not tabs: it switches what one region shows and has no
 * tab panels of its own (F-16). Arrow keys move between options; the group needs a name
 * (`aria-label`). Options keep one line each; a narrow screen scrolls the group sideways.
 */
export function Segmented({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Root> & { "aria-label": string }) {
  return (
    <RadioGroupPrimitive.Root
      orientation="horizontal"
      className={cn(
        "inline-flex h-8 max-w-full scrollbar-none items-center overflow-x-auto overflow-y-hidden rounded-md bg-muted p-0.5 pointer-coarse:h-10",
        className,
      )}
      {...props}
    />
  );
}

export function SegmentedItem({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset data-[state=checked]:bg-surface data-[state=checked]:text-foreground data-[state=checked]:shadow-xs pointer-coarse:h-9 [&_svg]:size-3.5",
        className,
      )}
      {...props}
    />
  );
}
