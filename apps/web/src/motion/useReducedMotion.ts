import { useSyncExternalStore } from 'react';
import type { MotionOverride } from './prefs.js';

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function getQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY);
  } catch {
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  const mql = getQuery();
  if (!mql) return () => {};
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }
  // Older Safari only supports the deprecated listener API.
  mql.addListener(onChange);
  return () => mql.removeListener(onChange);
}

/** Current OS `prefers-reduced-motion: reduce` value, read synchronously. */
export function readOsReducedMotion(): boolean {
  return getQuery()?.matches ?? false;
}

/** Live OS `prefers-reduced-motion: reduce` value. */
export function useOsReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, readOsReducedMotion, () => false);
}

/** Combines the OS preference with the in-app override. */
export function resolveReduced(override: MotionOverride, osReduced: boolean): boolean {
  if (override === 'reduce') return true;
  if (override === 'full') return false;
  return osReduced;
}

/**
 * Whether Reduced_Motion_Mode is active: `system` follows the OS, `reduce`
 * always reduces, `full` never reduces.
 */
export function useReducedMotion(override: MotionOverride = 'system'): boolean {
  return resolveReduced(override, useOsReducedMotion());
}
