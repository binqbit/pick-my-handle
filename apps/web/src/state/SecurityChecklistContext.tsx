import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { SECURITY_ITEM_IDS } from '../stages/security/guidance.js';
import type { SecurityItemId } from '../stages/security/guidance.js';
import { SECURITY_STORAGE_KEY, onStateReset } from './resetBus.js';

/** Manual Security checklist marks per account (viewKey). No secrets, only booleans. */
export type SecurityChecklistState = Record<string, Partial<Record<SecurityItemId, boolean>>>;

export function serializeSecurityChecklist(state: SecurityChecklistState): string {
  return JSON.stringify(state);
}

/** Parse stored marks, dropping anything that is not a known item set to `true`/`false`. */
export function deserializeSecurityChecklist(raw: string | null): SecurityChecklistState {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: SecurityChecklistState = {};
    for (const [viewKey, items] of Object.entries(parsed as Record<string, unknown>)) {
      if (!items || typeof items !== 'object' || Array.isArray(items)) continue;
      const marks: Partial<Record<SecurityItemId, boolean>> = {};
      for (const id of SECURITY_ITEM_IDS) {
        const v = (items as Record<string, unknown>)[id];
        if (typeof v === 'boolean') marks[id] = v;
      }
      out[viewKey] = marks;
    }
    return out;
  } catch {
    return {};
  }
}

function load(): SecurityChecklistState {
  try {
    return deserializeSecurityChecklist(localStorage.getItem(SECURITY_STORAGE_KEY));
  } catch {
    return {};
  }
}

interface SecurityChecklistValue {
  checklist: SecurityChecklistState;
  setChecked: (viewKey: string, item: SecurityItemId, checked: boolean) => void;
  reset: () => void;
}

const DEFAULT_VALUE: SecurityChecklistValue = {
  checklist: {},
  setChecked: () => {},
  reset: () => {},
};

const SecurityChecklistContext = createContext<SecurityChecklistValue>(DEFAULT_VALUE);

export function SecurityChecklistProvider({ children }: { children: ReactNode }) {
  const [checklist, setChecklist] = useState<SecurityChecklistState>(load);

  useEffect(() => {
    try {
      localStorage.setItem(SECURITY_STORAGE_KEY, serializeSecurityChecklist(checklist));
    } catch {
      /* storage may be unavailable; non-fatal */
    }
  }, [checklist]);

  const reset = useCallback(() => setChecklist({}), []);

  // LaunchContext.reset() clears this store too.
  useEffect(() => onStateReset(reset), [reset]);

  const value = useMemo<SecurityChecklistValue>(
    () => ({
      checklist,
      setChecked: (viewKey, item, checked) =>
        setChecklist((s) => ({ ...s, [viewKey]: { ...s[viewKey], [item]: checked } })),
      reset,
    }),
    [checklist, reset],
  );

  return (
    <SecurityChecklistContext.Provider value={value}>{children}</SecurityChecklistContext.Provider>
  );
}

/** The Security checklist. Outside a provider this returns an inert empty checklist. */
export function useSecurityChecklist(): SecurityChecklistValue {
  return useContext(SecurityChecklistContext);
}
