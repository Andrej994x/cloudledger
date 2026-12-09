"use client";

import { useState } from "react";
import { initials } from "@/lib/domain/format";
import { cn } from "@/lib/utils";
import { useAvatarUrl } from "./use-account";

/**
 * The user's profile picture, or their initials when there is none (or it cannot be
 * loaded). Hidden from assistive technology by default (the surrounding text names the
 * person); with `decorative={false}` the visible initials stay in the accessible name.
 */
export function UserAvatar({
  name,
  path,
  className,
  decorative = true,
}: {
  name: string;
  path: string | null | undefined;
  className?: string;
  decorative?: boolean;
}) {
  const url = useAvatarUrl(path);
  const [failed, setFailed] = useState<string | null>(null);
  const show = url && failed !== url;
  return (
    <span
      aria-hidden={decorative || undefined}
      className={cn(
        "relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-primary/15 text-xs font-semibold text-primary select-none",
        className,
      )}
    >
      {show ? (
        // Signed Storage URLs change per request; next/image would cache them by URL.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="size-full object-cover" onError={() => setFailed(url)} />
      ) : (
        initials(name)
      )}
    </span>
  );
}
