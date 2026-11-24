import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AvailabilityResult, LaunchPlan, PreparationConfig } from '@pmh/core';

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
  setHandle: (h: string) => void;
  setDescription: (d: string) => void;
  setResults: (r: Record<string, AvailabilityResult>) => void;
  setPlan: (p: LaunchPlan | null) => void;
  setPreparation: (p: PreparationConfig | null) => void;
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
      setHandle: (handle) => setState((s) => ({ ...s, handle })),
      setDescription: (description) => setState((s) => ({ ...s, description })),
      setResults: (results) => setState((s) => ({ ...s, results })),
      setPlan: (plan) => setState((s) => ({ ...s, plan })),
      setPreparation: (preparation) => setState((s) => ({ ...s, preparation })),
      reset: () => setState(EMPTY),
    }),
    [state],
  );

  return <LaunchContext.Provider value={value}>{children}</LaunchContext.Provider>;
}

export function useLaunch(): LaunchContextValue {
  const ctx = useContext(LaunchContext);
  if (!ctx) throw new Error('useLaunch must be used within LaunchProvider');
  return ctx;
}
