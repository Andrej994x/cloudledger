/**
 * Step-up authentication: sensitive operations (Azure connections and credentials, role and
 * access changes, member removal, invitations, account deletion) need an authenticator code
 * verified within the last 10 minutes. The database enforces it (`private.require_recent_mfa`
 * in `supabase/migrations/20261212000100_mfa_session_security.sql`) and answers with
 * `mfa_step_up_required`; the app then asks for a code and repeats the operation once.
 */
export const STEP_UP_CODE = "mfa_step_up_required";

/** Sign-in without a verified second factor where one is required (aal1 token). */
export const MFA_REQUIRED_CODE = "mfa_required";

/** Second sign-in step: verify or set up an authenticator (`src/app/mfa/page.tsx`). */
export const MFA_PATH = "/mfa";

/** `/mfa` with a return path (same-site paths only; `/mfa` re-checks with `safeNext`). */
export function mfaUrl(next: string): string {
  return `${MFA_PATH}?next=${encodeURIComponent(next)}`;
}

/** Same window as the database: an authenticator code verified within 10 minutes. */
export const STEP_UP_WINDOW_SECONDS = 10 * 60;

type AmrEntry = { method?: unknown; timestamp?: unknown };

const SECOND_FACTORS = new Set(["totp", "webauthn", "phone"]);

/** Newest second-factor verification (seconds since the epoch) in an `amr` claim, or null. */
export function lastSecondFactorAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let newest: number | null = null;
  for (const entry of amr as AmrEntry[]) {
    const t = entry?.timestamp;
    if (typeof entry?.method !== "string" || !SECOND_FACTORS.has(entry.method)) continue;
    if (typeof t === "number" && Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

/** Client-side copy of `private.mfa_recent`: decides whether to ask for a code up front. */
export function hasRecentSecondFactor(
  claims: { aal?: unknown; amr?: unknown } | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (claims?.aal !== "aal2") return false;
  const at = lastSecondFactorAt(claims.amr);
  return at !== null && at >= nowSeconds - STEP_UP_WINDOW_SECONDS && at <= nowSeconds + 60;
}

function mentions(value: unknown, code: string): boolean {
  return typeof value === "string" && value.includes(code);
}

/** True for a database or server-action error that asks for a fresh authenticator code. */
export function isStepUpRequired(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; message?: unknown; stepUp?: unknown };
  return e.stepUp === true || e.code === STEP_UP_CODE || mentions(e.message, STEP_UP_CODE);
}

/** True for an error raised because this session has not verified an authenticator yet. */
export function isMfaRequired(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; message?: unknown };
  return (
    e.code === MFA_REQUIRED_CODE ||
    (typeof e.message === "string" && /(^|\W)mfa_required(\W|$)/.test(e.message))
  );
}

// ---------------------------------------------------------------------------------------------
// Prompt: one dialog (StepUpDialog, mounted once in Providers) answers requests from anywhere.

type Listener = (request: StepUpRequest | null) => void;

export interface StepUpRequest {
  id: number;
  resolve: (verified: boolean) => void;
}

let current: StepUpRequest | null = null;
let nextId = 1;
const listeners = new Set<Listener>();

function publish() {
  for (const l of listeners) l(current);
}

export function subscribeStepUp(listener: Listener): () => void {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Asks the user for an authenticator code. Resolves true once a code was verified (the
 * session now carries a fresh `totp` entry), false when the dialog was dismissed. Concurrent
 * requests share one prompt.
 */
export function requestStepUp(): Promise<boolean> {
  if (listeners.size === 0) return Promise.resolve(false);
  if (current) {
    const pending = current;
    return new Promise((resolve) => {
      const previous = pending.resolve;
      pending.resolve = (ok) => {
        previous(ok);
        resolve(ok);
      };
    });
  }
  return new Promise((resolve) => {
    current = { id: nextId++, resolve };
    publish();
  });
}

/** Called by the dialog when it closes. */
export function settleStepUp(verified: boolean) {
  const request = current;
  current = null;
  publish();
  request?.resolve(verified);
}

export class StepUpCancelledError extends Error {
  constructor() {
    super("Confirm with your authenticator app to continue.");
    this.name = "StepUpCancelledError";
  }
}

/**
 * Runs `operation`; when it fails (throws, or returns `{ ok: false, stepUp: true }`) because
 * a recent authenticator code is needed, asks for one and runs it once more.
 */
export async function withStepUp<T>(operation: () => Promise<T>): Promise<T> {
  let first: T;
  try {
    first = await operation();
  } catch (error) {
    if (!isStepUpRequired(error)) throw error;
    if (!(await requestStepUp())) throw new StepUpCancelledError();
    return operation();
  }
  if (!isStepUpRequired(first)) return first;
  if (!(await requestStepUp())) return first;
  return operation();
}
