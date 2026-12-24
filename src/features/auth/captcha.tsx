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
export type CaptchaAction =
  "login" | "signup" | "recovery" | "resend" | "reauthenticate" | "contact";

export const CAPTCHA_FAILED =
  "The security check did not pass. Wait for it to finish, then try again.";
export const CAPTCHA_UNAVAILABLE =
  "The security check could not load. Check your connection or allow challenges.cloudflare.com in your content blocker, then try again.";

/** How long the Turnstile script may take to load before the check is reported as failed. */
export const CAPTCHA_LOAD_TIMEOUT_MS = 15_000;
/**
 * How long a rendered widget may take to produce a token without asking for an interaction.
 * Once Cloudflare asks for one, the person has as long as they need.
 */
export const CAPTCHA_TOKEN_TIMEOUT_MS = 30_000;

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      loading = null;
      script.remove();
      reject(new Error("Turnstile unavailable"));
    };
    // A script that never loads (a hanging connection) fails like one that errors, so the
    // form shows a recoverable state instead of waiting forever (A07-NV-2).
    const timer = setTimeout(fail, CAPTCHA_LOAD_TIMEOUT_MS);
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => {
      clearTimeout(timer);
      if (window.turnstile) resolve(window.turnstile);
      else fail();
    };
    script.onerror = fail;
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

/** `enabled = false` loads nothing yet; the check then starts when it becomes true. */
export function useCaptcha(action: CaptchaAction, enabled = true): Captcha {
  const siteKey = turnstileSiteKey();
  const container = useRef<HTMLDivElement | null>(null);
  const widgetId = useRef<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!siteKey || !enabled) return;
    let cancelled = false;
    let tokenTimer: ReturnType<typeof setTimeout> | undefined;
    const stopWaiting = () => clearTimeout(tokenTimer);
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !container.current) return;
        tokenTimer = setTimeout(() => {
          if (!cancelled) setUnavailable(true);
        }, CAPTCHA_TOKEN_TIMEOUT_MS);
        widgetId.current = turnstile.render(container.current, {
          sitekey: siteKey,
          action,
          appearance: "interaction-only",
          theme: "auto",
          "refresh-expired": "auto",
          callback: (value: string) => {
            stopWaiting();
            setToken(value);
            setUnavailable(false);
          },
          "before-interactive-callback": stopWaiting,
          "expired-callback": () => setToken(null),
          "timeout-callback": () => setToken(null),
          "error-callback": () => {
            stopWaiting();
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
      stopWaiting();
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, action, attempt, enabled]);

  /** Loads and renders the check again after a failure or a timeout. */
  const retry = useCallback(() => {
    setToken(null);
    setUnavailable(false);
    setAttempt((n) => n + 1);
  }, []);

  const reset = useCallback(() => {
    setToken(null);
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, []);

  const element =
    siteKey && enabled ? (
      <div className="grid gap-1.5" data-captcha={action}>
        <div ref={container} className="flex justify-center empty:hidden" />
        {unavailable ? (
          <div
            role="alert"
            className="grid gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"
          >
            <p>{CAPTCHA_UNAVAILABLE}</p>
            <button
              type="button"
              onClick={retry}
              className="justify-self-start font-medium underline underline-offset-2"
            >
              Try the security check again
            </button>
          </div>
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
