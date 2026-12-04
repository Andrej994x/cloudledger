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
 * The client scope selected in the top bar. `null` means the organization-wide view.
 * Persisted per workspace so a refresh keeps the user's context; every page reads it to
 * filter its queries and shows it in its header.
 */
interface ScopeValue {
  clientId: string | null;
  setClientId: (id: string | null) => void;
}

const ScopeContext = createContext<ScopeValue | null>(null);

export function ScopeProvider({
  storageKey,
  validClientIds,
  children,
}: {
  storageKey: string;
  /** When known, a stored id that is no longer accessible is discarded. */
  validClientIds?: readonly string[];
  children: ReactNode;
}) {
  const [clientId, setState] = useState<string | null>(null);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from storage after mount
      if (stored) setState(stored);
    } catch {
      // storage unavailable
    }
  }, [storageKey]);

  useEffect(() => {
    if (clientId && validClientIds && !validClientIds.includes(clientId)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- drop a stale scope
      setState(null);
    }
  }, [clientId, validClientIds]);

  const setClientId = useCallback(
    (id: string | null) => {
      setState(id);
      try {
        if (id) window.localStorage.setItem(storageKey, id);
        else window.localStorage.removeItem(storageKey);
      } catch {
        // storage unavailable
      }
    },
    [storageKey],
  );

  const value = useMemo(() => ({ clientId, setClientId }), [clientId, setClientId]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

export function useScope(): ScopeValue {
  const ctx = useContext(ScopeContext);
  if (!ctx) throw new Error("useScope must be used inside <ScopeProvider>.");
  return ctx;
}
