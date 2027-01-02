"use client";

import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { compareAccess } from "@/lib/data/access";
import { loadLiveWorkspace, type LiveWorkspace } from "@/lib/data/live-workspace";
import { settleStepUp } from "@/lib/mfa/step-up";
import { createClient } from "@/lib/supabase/client";
import { isSessionEnded, SESSION_ENDED_PATH } from "@/lib/supabase/session-ended";

/** How often an open page asks whether its member still has the same access. */
const CHECK_VISIBLE_MS = 30_000;
/** The same for a tab in the background. */
const CHECK_HIDDEN_MS = 120_000;
/** A check without an answer is given up, so that it does not stand in the way of the next one. */
const CHECK_TIMEOUT_MS = 20_000;
/** Loaded data is not shown for longer than this after the last confirmed access. */
export const CONFIRMED_FOR_MS = 5 * 60_000;

export type AccessCheck =
  /** `number` and `askedAt` are those of the beginning: an answer confirms what was true then. */
  | { state: "member"; number: number; askedAt: number; workspace: LiveWorkspace }
  /**
   * The database shows no membership: it was removed, or the session no longer meets the
   * organization's sign-in rules. The server tells them apart (`src/server/workspace.ts`).
   */
  | { state: "left" }
  /** Signed out, or signed in as somebody else, in another tab of this browser. */
  | { state: "other_session" }
  /** The session was ended elsewhere. */
  | { state: "ended" };

let begun = 0;
/** The number that the next check will have. */
export const nextCheckNumber = () => begun + 1;

async function checkAccess(
  userId: string,
  orgId: string,
  signal: AbortSignal,
): Promise<AccessCheck> {
  const number = ++begun;
  const askedAt = Date.now();
  const db = createClient();
  const { data, error } = await db.auth.getSession();
  // Nothing is known. When the session is really gone, the next check finds none, without an error.
  if (error) throw error;
  if (data.session?.user.id !== userId) return { state: "other_session" };
  try {
    const workspace = await loadLiveWorkspace(db, userId, orgId, signal);
    return workspace?.organization.id === orgId
      ? { state: "member", number, askedAt, workspace }
      : { state: "left" };
  } catch (e) {
    if (isSessionEnded(e)) return { state: "ended" };
    throw e;
  }
}

/** `ask` gets a signal that ends its requests when nobody waits for the answer any more. */
function withDeadline<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const over = new AbortController();
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("No answer")), CHECK_TIMEOUT_MS);
  });
  return Promise.race([ask(over.signal), deadline]).finally(() => {
    clearTimeout(timer);
    over.abort();
  });
}

/** Whether something that is drawn may no longer be seen according to this answer. */
export function takesAway(drawn: LiveWorkspace, check: AccessCheck | undefined): boolean {
  if (!check) return false;
  return check.state !== "member" || compareAccess(drawn, check.workspace) === "less";
}

/**
 * The member's own access to the open organization, asked again at an interval and whenever the
 * tab is shown or the network returns. Row Level Security decides what can be read; this only
 * lets an open page notice that the answer has changed (CX-J-01).
 */
export function accessQuery(initialWorkspace: LiveWorkspace) {
  const { user, organization } = initialWorkspace;
  return queryOptions({
    // Settings refresh `["live", organization, "workspace"]` after a change.
    queryKey: ["live", organization.id, "workspace", user.id] as const,
    queryFn: () => withDeadline((signal) => checkAccess(user.id, organization.id, signal)),
    initialData: (): AccessCheck => ({
      state: "member",
      number: 0,
      askedAt: Date.now(),
      workspace: initialWorkspace,
    }),
    // A page restored from the history can bring an old first answer.
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    refetchInterval: () =>
      typeof document !== "undefined" && document.visibilityState === "hidden"
        ? CHECK_HIDDEN_MS
        : CHECK_VISIBLE_MS,
    refetchIntervalInBackground: true,
    networkMode: "always",
    retry: false,
  });
}

export type AccessQuery = ReturnType<typeof accessQuery>;

/** Everything the browser still holds of what was loaded, except the access itself. */
export function dropLoadedData(qc: QueryClient, keep: AccessQuery["queryKey"]) {
  const kept = qc.getQueryCache().find({ queryKey: keep, exact: true });
  qc.removeQueries({ predicate: (q) => q !== kept });
  qc.getMutationCache().clear();
  // Messages and the question for a code can name what was just open.
  settleStepUp(false);
  toast.dismiss();
}

/** Leaves the organization's pages for good: a new document, and no way back to this one. */
export function leaveOrganization(state: Exclude<AccessCheck["state"], "member">) {
  window.location.replace(state === "ended" ? SESSION_ENDED_PATH : "/app");
}
