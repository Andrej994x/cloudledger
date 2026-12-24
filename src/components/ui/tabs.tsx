"use client";

import { Tabs as TabsPrimitive } from "radix-ui";
import * as React from "react";
import { useSidewaysScroll } from "@/lib/use-sideways-scroll";
import { cn } from "@/lib/utils";

export const Tabs = TabsPrimitive.Root;

/**
 * On a narrow screen the tabs scroll sideways: the edge fades while more tabs follow, and a
 * page opened on a later tab (`?tab=…`) shows that tab.
 */
export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  const { ref, start, end } = useSidewaysScroll<HTMLDivElement>();
  React.useEffect(() => {
    const list = ref.current;
    const active = list?.querySelector<HTMLElement>("[data-state=active]");
    if (!list || !active) return;
    const hidden = active.offsetLeft + active.offsetWidth - list.clientWidth - list.scrollLeft;
    if (hidden > 0) list.scrollLeft = active.offsetLeft - 24;
  }, [ref]);
  return (
    <TabsPrimitive.List
      ref={ref}
      className={cn(
        "relative flex h-9 max-w-full scrollbar-none items-center gap-1 overflow-x-auto overflow-y-hidden text-muted-foreground shadow-[inset_0_-1px_0_var(--border)] pointer-coarse:h-11",
        start && end
          ? "[mask-image:linear-gradient(to_right,transparent,black_2rem,black_calc(100%-2rem),transparent)]"
          : end
            ? "[mask-image:linear-gradient(to_left,transparent,black_2rem)]"
            : start && "[mask-image:linear-gradient(to_right,transparent,black_2rem)]",
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "relative inline-flex h-9 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50 data-[state=active]:border-primary data-[state=active]:text-foreground pointer-coarse:h-11 [&_svg]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("pt-4 outline-none", className)} {...props} />;
}
