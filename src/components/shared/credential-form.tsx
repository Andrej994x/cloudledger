"use client";

import type { FormHTMLAttributes } from "react";
import { useHydrated } from "@/components/layout/app-skeleton";

type Props = Omit<FormHTMLAttributes<HTMLFormElement>, "method" | "action"> & {
  /** Shown to visitors without JavaScript, who cannot use the form. */
  noScriptMessage?: string;
};

/**
 * A form that carries secrets (passwords, client secrets). Its submission is handled only by
 * the client `onSubmit` handler; native submission must never put the fields into a URL
 * (F-401). Therefore:
 * - `method="post"`: even an unexpected native submission sends a body, never a query string;
 * - every control sits in a fieldset that stays disabled until the handler is hydrated, so
 *   nothing can be typed or submitted before then, with scripts blocked or with JavaScript
 *   disabled (disabled controls are also never included in a native submission).
 */
/** Message for visitors without JavaScript; renders nothing when scripts run. */
export function NoScriptNotice({ message }: { message: string }) {
  return (
    <noscript>
      <p role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-sm">
        {message}
      </p>
    </noscript>
  );
}

export function CredentialForm({ children, noScriptMessage, className, ...props }: Props) {
  const hydrated = useHydrated();
  return (
    <form method="post" noValidate {...props} className={className} data-ready={hydrated}>
      <NoScriptNotice message={noScriptMessage ?? "JavaScript is required to use this form."} />
      <fieldset disabled={!hydrated} className="contents">
        {children}
      </fieldset>
    </form>
  );
}
