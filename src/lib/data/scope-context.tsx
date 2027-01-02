"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/**
 * The scope selected in the top bar (R8.4, G-01): organization (no client), client, and
 * optionally a subscription, project and/or environment within it. Subscriptions and projects
 * belong to one client, so they require a client; an environment can refine any scope.
 * Persisted per workspace so a refresh keeps the user's context; every page reads it to
 * filter its data and shows it in its header.
 */
export interface Scope {
  clientId: string | null;
  subscriptionId: string | null;
  projectId: string | null;
  environmentId: string | null;
}

export type Refinement = Pick<Scope, "subscriptionId" | "projectId" | "environmentId">;

interface ScopeValue extends Scope {
  /** Selecting another client clears the subscription and project (they belong to a client). */
  setClientId: (id: string | null) => void;
  setRefinement: (patch: Partial<Refinement>) => void;
}

const EMPTY: Scope = { clientId: null, subscriptionId: null, projectId: null, environmentId: null };

const ScopeContext = createContext<ScopeValue | null>(null);

/** Stored value: a JSON scope, or the plain client id written by earlier versions. */
export function parseStoredScope(raw: string | null): Scope {
  if (!raw) return EMPTY;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof Scope, unknown>>;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const str = (x: unknown) => (typeof x === "string" && x ? x : null);
      const clientId = str(v.clientId);
      return {
        clientId,
        subscriptionId: clientId ? str(v.subscriptionId) : null,
        projectId: clientId ? str(v.projectId) : null,
        environmentId: str(v.environmentId),
      };
    }
  } catch {
    // a plain id
  }
  return { ...EMPTY, clientId: raw };
}

export function ScopeProvider({
  storageKey,
  validClientIds,
  children,
}: {
  storageKey: string;
  /**
   * When known, a stored client that is not one of them is discarded. Read once: a page whose
   * clients were taken away is drawn again with a new provider (`src/features/live`).
   */
  validClientIds?: readonly string[];
  children: ReactNode;
}) {
  const [scope, setScope] = useState<Scope>(EMPTY);
  const [allowed] = useState(validClientIds);

  const persist = useCallback(
    (next: Scope) => {
      try {
        if (Object.values(next).some(Boolean))
          window.localStorage.setItem(storageKey, JSON.stringify(next));
        else window.localStorage.removeItem(storageKey);
      } catch {
        // storage unavailable
      }
    },
    [storageKey],
  );

  useEffect(() => {
    try {
      let stored = parseStoredScope(window.localStorage.getItem(storageKey));
      if (stored.clientId && allowed && !allowed.includes(stored.clientId)) {
        stored = { ...EMPTY, environmentId: stored.environmentId };
        persist(stored);
      }
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from storage after mount
      setScope(stored);
    } catch {
      // storage unavailable
    }
  }, [storageKey, allowed, persist]);

  const setClientId = useCallback(
    (id: string | null) =>
      setScope((s) => {
        const next: Scope =
          id === s.clientId
            ? s
            : {
                clientId: id,
                subscriptionId: null,
                projectId: null,
                environmentId: s.environmentId,
              };
        persist(next);
        return next;
      }),
    [persist],
  );

  const setRefinement = useCallback(
    (patch: Partial<Refinement>) =>
      setScope((s) => {
        const next: Scope = { ...s, ...patch };
        // Subscriptions and projects only exist within a client.
        if (!next.clientId) {
          next.subscriptionId = null;
          next.projectId = null;
        }
        persist(next);
        return next;
      }),
    [persist],
  );

  const value = useMemo(
    () => ({ ...scope, setClientId, setRefinement }),
    [scope, setClientId, setRefinement],
  );
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

export function useScope(): ScopeValue {
  const ctx = useContext(ScopeContext);
  if (!ctx) throw new Error("useScope must be used inside <ScopeProvider>.");
  return ctx;
}

/** Whether a subscription, project or environment narrows the client/organization scope. */
export function isRefined(s: Refinement): boolean {
  return !!(s.subscriptionId || s.projectId || s.environmentId);
}
