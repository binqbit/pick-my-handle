import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_PREFS, effectiveFxQuality, loadPrefs, savePrefs } from './prefs.js';
import type { FxQuality, MotionOverride, UiPrefs } from './prefs.js';
import { readOsReducedMotion, resolveReduced, useReducedMotion } from './useReducedMotion.js';

export interface MotionContextValue {
  /** Reduced_Motion_Mode: OS preference combined with the user override. */
  reduced: boolean;
  userOverride: MotionOverride;
  /** The stored FX choice. */
  fxQuality: FxQuality;
  /** The FX quality to render with (capped at `low` when reduced). */
  effectiveFx: FxQuality;
  setOverride: (override: MotionOverride) => void;
  setFxQuality: (quality: FxQuality) => void;
}

const MotionContext = createContext<MotionContextValue | null>(null);

/**
 * Owns UI_Prefs (persisted in `localStorage` `pmh.ui.v1`), resolves
 * Reduced_Motion_Mode, and mirrors it to `html[data-motion="reduce|full"]`
 * so CSS can react.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<UiPrefs>(() => loadPrefs());
  const reduced = useReducedMotion(prefs.userOverride);

  useLayoutEffect(() => {
    document.documentElement.dataset.motion = reduced ? 'reduce' : 'full';
  }, [reduced]);

  useLayoutEffect(
    () => () => {
      delete document.documentElement.dataset.motion;
    },
    [],
  );

  const update = useCallback((patch: Partial<UiPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  const setOverride = useCallback(
    (userOverride: MotionOverride) => update({ userOverride }),
    [update],
  );
  const setFxQuality = useCallback((fxQuality: FxQuality) => update({ fxQuality }), [update]);

  const value = useMemo<MotionContextValue>(
    () => ({
      reduced,
      userOverride: prefs.userOverride,
      fxQuality: prefs.fxQuality,
      effectiveFx: effectiveFxQuality(prefs.fxQuality, reduced),
      setOverride,
      setFxQuality,
    }),
    [reduced, prefs.userOverride, prefs.fxQuality, setOverride, setFxQuality],
  );

  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

const noop = (): void => {};

/**
 * Motion preferences from the nearest `MotionProvider`. Outside a provider
 * (e.g. isolated component tests) it returns defaults resolved against the
 * current OS preference, with no-op setters.
 */
export function useMotion(): MotionContextValue {
  const ctx = useContext(MotionContext);
  if (ctx) return ctx;
  const reduced = resolveReduced(DEFAULT_PREFS.userOverride, readOsReducedMotion());
  return {
    reduced,
    userOverride: DEFAULT_PREFS.userOverride,
    fxQuality: DEFAULT_PREFS.fxQuality,
    effectiveFx: effectiveFxQuality(DEFAULT_PREFS.fxQuality, reduced),
    setOverride: noop,
    setFxQuality: noop,
  };
}
