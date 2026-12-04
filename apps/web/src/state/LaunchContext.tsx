import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AvailabilityResult, LaunchPlan, PreparationConfig } from '@pmh/core';
import { resetPersistedState } from './resetBus.js';

/**
 * An account credential the agent generated during registration. Held in memory
 * ONLY (never persisted to localStorage) so a leaked store can't expose a
 * password. The Registry page offers a one-time export the user saves to their
 * password manager.
 */
export interface AccountCredential {
  nodeId: string;
  viewKey: string;
  displayName: string;
  login: string;
  password: string;
}

/**
 * Shared launch state across stages (Search -> Plan -> Register).
 *
 * Persisted to localStorage so a page reload does not lose progress — matching
 * the product principle that a reload resumes rather than resets. Secrets are
 * never stored here; only the handle, availability results, and the plan.
 */
interface LaunchState {
  handle: string;
  /** The brand description, if the search was a description (for the Plan step). */
  description: string;
  results: Record<string, AvailabilityResult>;
  plan: LaunchPlan | null;
  /** Preparation choices (profile, email, registrar) for the Register step. */
  preparation: PreparationConfig | null;
}

interface LaunchContextValue extends LaunchState {
  /** In-memory only: agent-generated credentials for export (never persisted). */
  credentials: AccountCredential[];
  setHandle: (h: string) => void;
  setDescription: (d: string) => void;
  setResults: (r: Record<string, AvailabilityResult>) => void;
  setPlan: (p: LaunchPlan | null) => void;
  setPreparation: (p: PreparationConfig | null) => void;
  /** Add or replace a generated credential (keyed by nodeId). */
  upsertCredential: (c: AccountCredential) => void;
  reset: () => void;
}

const STORAGE_KEY = 'pmh.launch.v1';
const EMPTY: LaunchState = {
  handle: '',
  description: '',
  results: {},
  plan: null,
  preparation: null,
};

const LaunchContext = createContext<LaunchContextValue | null>(null);

function load(): LaunchState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<LaunchState>;
    return {
      handle: parsed.handle ?? '',
      description: parsed.description ?? '',
      results: parsed.results ?? {},
      plan: parsed.plan ?? null,
      preparation: parsed.preparation ?? null,
    };
  } catch {
    return EMPTY;
  }
}

export function LaunchProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LaunchState>(load);
  // Credentials live in memory only — intentionally NOT persisted (no secrets
  // in localStorage; they vanish on reload, matching the no-secret-storage rule).
  const [credentials, setCredentials] = useState<AccountCredential[]>([]);

  // Persist on every change (debounced by React batching is enough here).
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* storage may be unavailable; non-fatal */
    }
  }, [state]);

  const value = useMemo<LaunchContextValue>(
    () => ({
      ...state,
      credentials,
      setHandle: (handle) => setState((s) => ({ ...s, handle })),
      setDescription: (description) => setState((s) => ({ ...s, description })),
      setResults: (results) => setState((s) => ({ ...s, results })),
      setPlan: (plan) => setState((s) => ({ ...s, plan })),
      setPreparation: (preparation) => setState((s) => ({ ...s, preparation })),
      upsertCredential: (c) =>
        setCredentials((list) => {
          const i = list.findIndex((x) => x.nodeId === c.nodeId);
          if (i === -1) return [...list, c];
          const next = [...list];
          next[i] = c;
          return next;
        }),
      reset: () => {
        setState(EMPTY);
        setCredentials([]);
        // Brand draft, per-account statuses and Security checklist reset together.
        resetPersistedState();
      },
    }),
    [state, credentials],
  );

  return <LaunchContext.Provider value={value}>{children}</LaunchContext.Provider>;
}

export function useLaunch(): LaunchContextValue {
  const ctx = useContext(LaunchContext);
  if (!ctx) throw new Error('useLaunch must be used within LaunchProvider');
  return ctx;
}
