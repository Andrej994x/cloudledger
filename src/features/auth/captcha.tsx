"use client";

import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { turnstileSiteKey } from "@/lib/env/public";
import { TURNSTILE_ORIGIN } from "@/lib/security/csp";

/**
 * Cloudflare Turnstile for the requests Supabase Auth protects with CAPTCHA (password sign-in,
 * sign-up, password reset and email resend). The browser only obtains a token; Supabase Auth
 * verifies it with Cloudflare on the server (siteverify) and refuses the request without a valid
 * one (400 `captcha_failed`). A token is single-use: call `reset()` after every request.
 *
 * The widget runs in "interaction-only" mode, so most people never see it; it appears only when
 * Cloudflare asks for an interaction. Loaded on demand from Cloudflare (allowed by the CSP through
 * 'strict-dynamic': this script is inserted by the page's own nonce-carrying code).
 */

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const TURNSTILE_SCRIPT = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;

/** Turnstile `action` values, visible in Cloudflare's analytics (max 32 chars, [a-z0-9_-]). */
export type CaptchaAction = "login" | "signup" | "recovery" | "resend" | "reauthenticate";

export const CAPTCHA_FAILED =
  "The security check did not pass. Wait for it to finish, then try again.";
export const CAPTCHA_UNAVAILABLE =
  "The security check could not load. Check your connection or allow challenges.cloudflare.com in your content blocker, then reload the page.";

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile unavailable"));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("Turnstile unavailable"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export interface Captcha {
  /** A CAPTCHA is configured for this deployment. */
  required: boolean;
  /** A request may be sent: no CAPTCHA is configured, or a fresh token is available. */
  ready: boolean;
  /** `{ captchaToken }` for supabase-js auth options (empty when no CAPTCHA is configured). */
  options: { captchaToken?: string };
  /** Obtain a new token after a request (tokens are single-use). */
  reset: () => void;
  /** The widget and its status; render it inside the form. */
  element: ReactNode;
}

export function useCaptcha(action: CaptchaAction): Captcha {
  const siteKey = turnstileSiteKey();
  const container = useRef<HTMLDivElement | null>(null);
  const widgetId = useRef<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !container.current) return;
        widgetId.current = turnstile.render(container.current, {
          sitekey: siteKey,
          action,
          appearance: "interaction-only",
          theme: "auto",
          "refresh-expired": "auto",
          callback: (value: string) => {
            setToken(value);
            setUnavailable(false);
          },
          "expired-callback": () => setToken(null),
          "timeout-callback": () => setToken(null),
          "error-callback": () => {
            setToken(null);
            setUnavailable(true);
          },
        });
      })
      .catch(() => {
        if (!cancelled) setUnavailable(true);
      });
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, action]);

  const reset = useCallback(() => {
    setToken(null);
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, []);

  const element = siteKey ? (
    <div className="grid gap-1.5" data-captcha={action}>
      <div ref={container} className="flex justify-center empty:hidden" />
      {unavailable ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {CAPTCHA_UNAVAILABLE}
        </p>
      ) : token === null ? (
        <p
          role="status"
          className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground"
        >
          <Loader2 aria-hidden className="size-3 animate-spin" />
          Running a quick security check…
        </p>
      ) : null}
    </div>
  ) : null;

  return {
    required: siteKey !== null,
    ready: siteKey === null || token !== null,
    options: siteKey && token ? { captchaToken: token } : {},
    reset,
    element,
  };
}
